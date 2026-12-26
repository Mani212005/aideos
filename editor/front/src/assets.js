// File Description: the addresses of the pictures and example films that the scripts of the front page use.
// Inputs and outputs: files in editor/front/assets -> addresses that Vite writes into the build.
// Used by: editor/front/src/opening.js.
import frame1 from '../assets/f-1.jpg';
import frame2 from '../assets/f-2.jpg';
import frame3 from '../assets/f-3.jpg';
import frame4 from '../assets/f-4.jpg';
import studio from '../assets/studio.jpg';
import both from '../assets/film/both.mp4';
import sky from '../assets/film/sky.mp4';
import biggerSun from '../assets/film/bigger.mp4';

export const pictures = { frame1, frame2, frame3, frame4, studio };
export const films = { both, sky, biggerSun };
