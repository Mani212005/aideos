# Footage fixture clips

Synthetic test material generated with ffmpeg's lavfi sources (no third-party footage, no audio track):

- `broll-16fps.mp4`: the B-roll shape the pipeline renders (832 x 480, 16 fps, untagged colour, so BT.601):
  `ffmpeg -f lavfi -i "mandelbrot=size=832x480:rate=16:start_scale=1.5:end_scale=0.2,trim=duration=5.5" -c:v libx264 -preset slow -crf 34 -pix_fmt yuv420p -an broll-16fps.mp4`
- `clip-24fps-bt709.mp4`: an imported clip shape (1280 x 720, 24 fps, tagged BT.709):
  `ffmpeg -f lavfi -i "testsrc2=size=1280x720:rate=24:duration=4.5" -c:v libx264 -preset slow -crf 35 -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -an clip-24fps-bt709.mp4`
