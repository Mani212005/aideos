// File Description: Lean macOS Metal instanced 3D/2D frame renderer reading packed Cinema frames on stdin and writing RGBA8 frames on stdout.
// Inputs and outputs: CLI flags (--width, --height, --shader, --atlas, --atlas-size) plus stdin packed frame stream -> stdout RGBA pixel frames and stderr timing telemetry.
// Used by: backend/cinema/craft/metalStage.ts.

#import <Metal/Metal.h>
#import <Foundation/Foundation.h>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

// Exits cleanly with a diagnostic message if Metal shader or pipeline compilation fails.
static void requirePipeline(id result, NSError *error, const char *label) {
  if (!result) {
    fprintf(stderr, "metal_error %s: %s\n", label, error ? [[error localizedDescription] UTF8String] : "unknown");
    exit(2);
  }
}

// Parses command-line options for frame dimensions, shader source path, and RGBA texture atlas.
struct StageArgs {
  int width = 1080;
  int height = 1920;
  int atlasWidth = 4096;
  int atlasHeight = 4096;
  std::string shaderPath;
  std::string atlasPath;
};

// Reads CLI flags into a validated StageArgs struct.
static StageArgs parseArgs(int argc, char **argv) {
  StageArgs args;
  for (int i = 1; i < argc; i++) {
    std::string flag = argv[i];
    if (flag == "--width" && i + 1 < argc) {
      args.width = atoi(argv[++i]);
    } else if (flag == "--height" && i + 1 < argc) {
      args.height = atoi(argv[++i]);
    } else if (flag == "--atlas-width" && i + 1 < argc) {
      args.atlasWidth = atoi(argv[++i]);
    } else if (flag == "--atlas-height" && i + 1 < argc) {
      args.atlasHeight = atoi(argv[++i]);
    } else if (flag == "--shader" && i + 1 < argc) {
      args.shaderPath = argv[++i];
    } else if (flag == "--atlas" && i + 1 < argc) {
      args.atlasPath = argv[++i];
    }
  }
  if (args.width <= 0 || args.height <= 0 || args.shaderPath.empty() || args.atlasPath.empty()) {
    fprintf(stderr, "Usage: stage --width W --height H --shader lens.metal --atlas atlas.raw --atlas-width AW --atlas-height AH\n");
    exit(1);
  }
  return args;
}

// Returns elapsed milliseconds between two steady_clock timestamps.
static double elapsedMs(std::chrono::steady_clock::time_point a, std::chrono::steady_clock::time_point b) {
  return std::chrono::duration<double, std::milli>(b - a).count();
}

// Entry point: compiles Metal pipelines, uploads the RGBA texture atlas, and renders every frame packet from stdin.
int main(int argc, char **argv) {
  @autoreleasepool {
    StageArgs args = parseArgs(argc, argv);
    auto t0 = std::chrono::steady_clock::now();

    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) {
      fprintf(stderr, "metal_error device: no Metal GPU available\n");
      return 2;
    }
    id<MTLCommandQueue> queue = [device newCommandQueue];

    NSError *err = nil;
    NSString *shaderFile = [NSString stringWithUTF8String:args.shaderPath.c_str()];
    NSString *src = [NSString stringWithContentsOfFile:shaderFile encoding:NSUTF8StringEncoding error:&err];
    requirePipeline(src, err, "read_shader");

    id<MTLLibrary> lib = [device newLibraryWithSource:src options:nil error:&err];
    requirePipeline(lib, err, "compile_shader");

    MTLRenderPipelineDescriptor *desc = [MTLRenderPipelineDescriptor new];
    desc.vertexFunction = [lib newFunctionWithName:@"vertexMain"];
    desc.fragmentFunction = [lib newFunctionWithName:@"shade"];
    desc.colorAttachments[0].pixelFormat = MTLPixelFormatRGBA8Unorm;
    desc.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
    id<MTLRenderPipelineState> renderPipe = [device newRenderPipelineStateWithDescriptor:desc error:&err];
    requirePipeline(renderPipe, err, "render_pipeline");

    id<MTLComputePipelineState> postPipe =
        [device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"lens"] error:&err];
    requirePipeline(postPipe, err, "compute_pipeline");

    MTLDepthStencilDescriptor *depthDesc = [MTLDepthStencilDescriptor new];
    depthDesc.depthCompareFunction = MTLCompareFunctionLess;
    depthDesc.depthWriteEnabled = YES;
    id<MTLDepthStencilState> depthState = [device newDepthStencilStateWithDescriptor:depthDesc];

    auto tCompiled = std::chrono::steady_clock::now();

    auto makeTexture = [&](MTLPixelFormat fmt, int width, int height, MTLTextureUsage usage) {
      MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:fmt
                                                                                    width:width
                                                                                   height:height
                                                                                mipmapped:NO];
      td.usage = usage;
      return [device newTextureWithDescriptor:td];
    };

    id<MTLTexture> colorTex = makeTexture(MTLPixelFormatRGBA8Unorm, args.width, args.height,
                                          MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead);
    id<MTLTexture> depthTex = makeTexture(MTLPixelFormatDepth32Float, args.width, args.height,
                                          MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead);
    id<MTLTexture> outTex = makeTexture(MTLPixelFormatRGBA8Unorm, args.width, args.height,
                                        MTLTextureUsageShaderWrite);
    id<MTLTexture> atlasTex = makeTexture(MTLPixelFormatRGBA8Unorm, args.atlasWidth, args.atlasHeight,
                                          MTLTextureUsageShaderRead);

    FILE *atlasFile = fopen(args.atlasPath.c_str(), "rb");
    if (!atlasFile) {
      fprintf(stderr, "metal_error atlas: could not open %s\n", args.atlasPath.c_str());
      return 5;
    }
    const int chunkRows = std::min(128, args.atlasHeight);
    std::vector<unsigned char> buf(static_cast<size_t>(args.atlasWidth) * 4 * chunkRows);
    for (int row = 0; row < args.atlasHeight; row += chunkRows) {
      int rowsThisChunk = std::min(chunkRows, args.atlasHeight - row);
      size_t bytesNeeded = static_cast<size_t>(args.atlasWidth) * 4 * rowsThisChunk;
      if (fread(buf.data(), 1, bytesNeeded, atlasFile) != bytesNeeded) {
        fclose(atlasFile);
        fprintf(stderr, "metal_error atlas: short read at row %d\n", row);
        return 6;
      }
      [atlasTex replaceRegion:MTLRegionMake2D(0, row, args.atlasWidth, rowsThisChunk)
                  mipmapLevel:0
                    withBytes:buf.data()
                  bytesPerRow:static_cast<size_t>(args.atlasWidth) * 4];
    }
    fclose(atlasFile);
    auto tAtlas = std::chrono::steady_clock::now();

    fprintf(stderr, "METRIC shader_compile_ms=%.3f atlas_upload_ms=%.3f\n",
            elapsedMs(t0, tCompiled), elapsedMs(tCompiled, tAtlas));
    fflush(stderr);

    buf.resize(static_cast<size_t>(args.width) * args.height * 4);

    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
    pass.colorAttachments[0].texture = colorTex;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.depthAttachment.texture = depthTex;
    pass.depthAttachment.clearDepth = 1.0;
    pass.depthAttachment.loadAction = MTLLoadActionClear;
    pass.depthAttachment.storeAction = MTLStoreActionStore;

    int count[2];
    float params[24];
    int frameCounter = 0;
    size_t bufferCapacity = 0;
    id<MTLBuffer> instanceBuf = nil;

    while (fread(count, sizeof(int), 2, stdin) == 2) {
      @autoreleasepool {
        auto tf0 = std::chrono::steady_clock::now();
        if (count[0] < 0 || count[1] < 0 || count[0] + count[1] > 100000) {
          fprintf(stderr, "metal_error counts: invalid box=%d overlay=%d\n", count[0], count[1]);
          return 3;
        }
        if (fread(params, sizeof(float), 24, stdin) != 24) {
          fprintf(stderr, "metal_error params: short read\n");
          return 4;
        }

        size_t dataBytes = 96ULL * static_cast<size_t>(count[0] + count[1]);
        size_t needed = dataBytes + 16;
        if (!instanceBuf || bufferCapacity < needed) {
          bufferCapacity = std::max<size_t>(needed, 65536);
          instanceBuf = [device newBufferWithLength:bufferCapacity options:MTLResourceStorageModeShared];
        }
        if (dataBytes > 0 && fread(instanceBuf.contents, 1, dataBytes, stdin) != dataBytes) {
          fprintf(stderr, "metal_error payload: short read\n");
          return 4;
        }

        id<MTLCommandBuffer> cmd = [queue commandBuffer];
        id<MTLRenderCommandEncoder> enc = [cmd renderCommandEncoderWithDescriptor:pass];
        [enc setRenderPipelineState:renderPipe];
        [enc setDepthStencilState:depthState];
        [enc setVertexBytes:params length:96 atIndex:0];
        [enc setVertexBuffer:instanceBuf offset:0 atIndex:1];
        [enc setFragmentTexture:atlasTex atIndex:0];
        [enc setFragmentBytes:params length:96 atIndex:0];
        if (count[0] > 0) {
          [enc drawPrimitives:MTLPrimitiveTypeTriangle
                  vertexStart:0
                  vertexCount:36
                instanceCount:static_cast<NSUInteger>(count[0])];
        }
        [enc endEncoding];

        id<MTLComputeCommandEncoder> comp = [cmd computeCommandEncoder];
        [comp setComputePipelineState:postPipe];
        [comp setTexture:colorTex atIndex:0];
        [comp setTexture:depthTex atIndex:1];
        [comp setTexture:outTex atIndex:2];
        [comp setTexture:atlasTex atIndex:3];
        [comp setBytes:params length:96 atIndex:0];
        [comp setBuffer:instanceBuf offset:static_cast<NSUInteger>(count[0]) * 96 atIndex:1];
        [comp setBytes:(count + 1) length:4 atIndex:2];
        [comp dispatchThreads:MTLSizeMake(static_cast<NSUInteger>(args.width),
                                          static_cast<NSUInteger>(args.height), 1)
        threadsPerThreadgroup:MTLSizeMake(16, 16, 1)];
        [comp endEncoding];

        [cmd commit];
        [cmd waitUntilCompleted];
        if (cmd.error) {
          fprintf(stderr, "metal_error cmd: %s\n", [[cmd.error localizedDescription] UTF8String]);
          return 9;
        }

        [outTex getBytes:buf.data()
             bytesPerRow:static_cast<size_t>(args.width) * 4
              fromRegion:MTLRegionMake2D(0, 0, args.width, args.height)
             mipmapLevel:0];
        if (fwrite(buf.data(), 1, buf.size(), stdout) != buf.size()) {
          fprintf(stderr, "metal_error stdout: short write\n");
          return 7;
        }
        fflush(stdout);

        auto tf1 = std::chrono::steady_clock::now();
        fprintf(stderr, "FRAME %d %.3f\n", frameCounter++, elapsedMs(tf0, tf1));
        fflush(stderr);
      }
    }
    return 0;
  }
}
