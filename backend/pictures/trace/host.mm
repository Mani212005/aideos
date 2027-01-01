// File Description: Run the trusted Metal kernels in small dispatches and check every GPU result.
// Inputs and outputs: Combined Metal source on stdin and camera floats in argv to linear RGBA on stdout.
// Used by: trace/render.ts on macOS.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <cstdio>
#include <cstdlib>

static void fail(const char *message, NSError *error = nil) {
  fprintf(stderr, "%s %s\n", message, error ? error.localizedDescription.UTF8String : "");
  exit(1);
}

int main(int argc, char **argv) {
  @autoreleasepool {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device || ![device supportsFamily:MTLGPUFamilyApple4])
      fail("Cinematic 3D needs a Mac with Apple silicon and Metal. No picture was drawn.");
    if (argc != 56)
      fail("Missing camera settings.");
    float u[52];
    for (int i = 0; i < 52; i++)
      u[i] = atof(argv[i + 2]);
    int samples = atoi(argv[1]), width = u[0] / u[2], height = u[1] / u[2];
    if (samples < 1 || samples > 96 || width < 1 || height < 1 || width > 1920 || height > 1920 ||
        width * height > 1920 * 1080)
      fail("Picture size or sample count is out of range.");
    int aw = atoi(argv[54]), ah = atoi(argv[55]);
    if (aw < 1 || ah < 1 || aw > 4096 || ah > 4096 || aw * ah > 4194304)
      fail("Picture atlas is too large.");
    NSFileHandle *input = [NSFileHandle fileHandleWithStandardInput];
    NSData *rgba = [input readDataToEndOfFile];
    if (rgba.length <= aw * ah * 4)
      fail("Incomplete picture atlas.");
    auto descriptor = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm_sRGB
                                                                         width:aw
                                                                        height:ah
                                                                     mipmapped:NO];
    descriptor.usage = MTLTextureUsageShaderRead;
    id<MTLTexture> atlas = [device newTextureWithDescriptor:descriptor];
    if (!atlas)
      fail("Metal could not load the picture atlas.");
    [atlas replaceRegion:MTLRegionMake2D(0, 0, aw, ah) mipmapLevel:0 withBytes:rgba.bytes bytesPerRow:aw * 4];
    const NSUInteger offset = aw * ah * 4;
    NSData *data = [rgba subdataWithRange:NSMakeRange(offset, rgba.length - offset)];
    NSString *source = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    NSError *error = nil;
    id<MTLLibrary> lib = [device newLibraryWithSource:source options:nil error:&error];
    if (!lib)
      fail("Metal could not compile the scene.", error);
    auto pipeline = [&](NSString *name) {
      NSError *problem = nil;
      auto p = [device newComputePipelineStateWithFunction:[lib newFunctionWithName:name] error:&problem];
      if (!p)
        fail("Metal could not prepare the scene.", problem);
      return p;
    };
    auto render = pipeline(@"render"), prep = pipeline(@"prep"), filter = pipeline(@"atrous");
    const size_t pixels = width * height;
    auto buffer = [&]() {
      auto b = [device newBufferWithLength:pixels * 16 options:MTLResourceStorageModeShared];
      if (!b)
        fail("Metal ran out of memory. Try a draft.");
      return b;
    };
    auto color = buffer(), albedo = buffer(), normal = buffer(), a = buffer(), b = buffer();
    id<MTLCommandQueue> queue = [device newCommandQueue];
    if (!queue)
      fail("Metal could not start a drawing queue.");
    auto dispatch = [&](id<MTLComputePipelineState> pipe, int x, int y, int sample, int stride,
                        id<MTLBuffer> in, id<MTLBuffer> out, int w, int h) {
      @autoreleasepool {
        id<MTLCommandBuffer> command = [queue commandBuffer];
        id<MTLComputeCommandEncoder> encoder = [command computeCommandEncoder];
        if (!encoder)
          fail("Metal could not begin a tile.");
        [encoder setComputePipelineState:pipe];
        if (pipe == render)
          [encoder setTexture:atlas atIndex:0];
        int tile[] = {x, y, sample, stride};
        [encoder setBytes:tile length:sizeof(tile) atIndex:0];
        [encoder setBytes:u length:sizeof(u) atIndex:1];
        [encoder setBuffer:in offset:0 atIndex:2];
        [encoder setBuffer:albedo offset:0 atIndex:3];
        [encoder setBuffer:normal offset:0 atIndex:4];
        if (out)
          [encoder setBuffer:out offset:0 atIndex:5];
        [encoder dispatchThreads:MTLSizeMake(w, h, 1) threadsPerThreadgroup:MTLSizeMake(8, 8, 1)];
        [encoder endEncoding];
        [command commit];
        [command waitUntilCompleted];
        if (command.status != MTLCommandBufferStatusCompleted)
          fail("Metal failed while drawing.", command.error);
      }
    };
    const int tile = 160;
    for (int s = 0; s < samples; ++s)
      for (int y = 0; y < height; y += tile)
        for (int x = 0; x < width; x += tile)
          dispatch(render, x, y, s, width, color, nil, MIN(tile, width - x), MIN(tile, height - y));
    dispatch(prep, 0, samples, width, height, color, a, width, height);
    for (int step = 1; step <= 16; step *= 2) {
      dispatch(filter, step, samples, width, height, a, b, width, height);
      auto previous = a;
      a = b;
      b = previous;
    }
    dispatch(prep, 1, samples, width, height, a, b, width, height);
    float *output = (float *)b.contents, *coverage = (float *)albedo.contents;
    for (size_t i = 3; i < pixels * 4; i += 4)
      output[i] = coverage[i] / samples;
    if (fwrite(output, 16, pixels, stdout) != pixels)
      fail("Could not return the picture.");
  }
}
