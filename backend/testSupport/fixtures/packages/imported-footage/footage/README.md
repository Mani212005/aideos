# Imported footage fixture clips and images

Synthetic test material generated with ffmpeg's lavfi sources (no third-party footage, no third-party sound):

- `clip-a-24fps-stereo.mp4`: an imported clip shape with a stereo sound track (1280 x 720, 24 fps, tagged BT.709; a 330 Hz tone on the left channel, 550 Hz on the right, AAC):
  `ffmpeg -f lavfi -i "testsrc2=size=1280x720:rate=24:duration=6" -f lavfi -i "sine=frequency=330:sample_rate=48000:duration=6" -f lavfi -i "sine=frequency=550:sample_rate=48000:duration=6" -filter_complex "[1][2]amerge=inputs=2[a]" -map 0:v -map "[a]" -c:v libx264 -preset slow -crf 35 -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a aac -b:a 128k clip-a-24fps-stereo.mp4`
- `clip-b-16fps-mono.mp4`: the B-roll shape with a mono sound track (832 x 480, 16 fps, untagged colour, so BT.601; an 880 Hz tone at 44.1 kHz, AAC):
  `ffmpeg -f lavfi -i "mandelbrot=size=832x480:rate=16:start_scale=1.5:end_scale=0.2,trim=duration=5" -f lavfi -i "sine=frequency=880:sample_rate=44100:duration=5" -c:v libx264 -preset slow -crf 34 -pix_fmt yuv420p -c:a aac -b:a 96k -ac 1 clip-b-16fps-mono.mp4`
- `../images/badge.png` and `../images/badge.jpg`: one 480 x 320 frame of lavfi `testsrc`, as an 8-bit PNG and a baseline JPEG with no colour profile or EXIF block:
  `ffmpeg -f lavfi -i "testsrc=size=480x320:rate=1:duration=1" -frames:v 1 badge.png` then `ffmpeg -i badge.png -q:v 3 badge.jpg`

The journey writes the linked audio clip's retimed copy (`clip-a-24fps-stereo.x1.5.wav`, the `retimedSrc` the film names) into its own copy of the package before rendering.
