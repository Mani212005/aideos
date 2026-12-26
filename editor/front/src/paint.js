// File Description: the paint of the house: where its openings and lamps are, how light falls, and one painted material for every part.
// Inputs and outputs: two pigments and optional shader lines -> three.js materials that read the shared light values L.
// Used by: editor/front/src/opening.js, starFilm.js and picture.js.
import { T, lerp, rnd } from './kit.js';
import { LAMPS } from './crew.js';
// A point in the scene.
export const V = (x, y, z = 0) => new T.Vector3(x, y, z);
// Where the openings and lamps of the house are; walls stand at z=0 and face the viewer.
export const DOOR = [2.02, 1.6, 0.47, 1.0];
export const WIN = [4.12, 2.02, 0.74, 0.6];
export const EYE = [3.1, 4.02, 0.36];
export const LAMP = V(2.86, 2.75, 0.34);
export const NB = 14;
export const bulbs = [];
for (let i = 0; i < NB; i++) {
  const u = i / (NB - 1);
  const a = Math.abs(u - 0.5) * 2;
  bulbs.push(V(lerp(0.42, 5.78, u), 5.12 - a * 1.92 - 0.13 * Math.sin(u * Math.PI * 6) ** 2, 0.5));
}
// Everything that changes with time and scroll and that the painted materials read.
export const L = {
  time: { value: 0 },
  win: { value: 1 },
  door: { value: 0 },
  eye: { value: 0 },
  lamp: { value: 0 },
  bulb: { value: new Float32Array(NB) },
  bp: { value: bulbs },
  open: { value: 0 },
  boil: { value: 0 },
  fl: { value: V(0, 0, 0) },
  home: { value: 0 },
  rm: { value: new Float32Array(6) },
  fo: { value: 0 },
};
// Soft noise for pigment, paper and clouds.
export const NOISE = `float h1(vec2 p){
p=fract(p*vec2(123.34,456.21));
p+=dot(p,p+45.32);
return fract(p.x*p.y);
}
float no(vec2 p){
vec2 i=floor(p),f=fract(p);
f=f*f*(3.-2.*f);
return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);
}
float fb(vec2 p){
float a=.5,s=0.;
for(int i=0;i<5;i++){
s+=a*no(p);
p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;
a*=.5;
}
return s;
}`;
// Light: a blue night, a warm room behind each opening (its real shape falls on the ground), one lantern, a string of bulbs.
const LIGHT = `uniform float time,win,door,eye,lamp,open,home,fo,rm[6];
const vec2 RC[6]=vec2[6](${LAMPS.map((q) => `vec2(${q.map((x) => x.toFixed(3))})`)});
uniform vec3 fl;
uniform float bulb[${NB}];
uniform vec3 bp[${NB}];
float bars(vec2 q,vec2 c,vec2 h,float s){
vec2 d=abs(q-c)-h;
return (1.-smoothstep(-s,s,d.x))*(1.-smoothstep(-s,s,d.y));
}
vec3 lit(vec3 P,vec3 N){
vec3 c=vec3(.085,.125,.34)*(.75+.35*N.y)+vec3(.05,.09,.2)*max(dot(N,normalize(vec3(-.6,.5,.6))),0.)+fl*(.30+.70*max(dot(N,normalize(vec3(-.15,.62,.75))),0.));
// Inside the house only the lamp of that room counts.
if(P.z<=.015&&P.z>-1.65&&P.x>.80&&P.x<5.40&&P.y>.40&&P.y<5.02-.783*abs(P.x-3.1)){
int k=P.y>3.17?5:P.y>1.77?(P.x>3.1?3:4):P.x<2.4?0:P.x<3.8?1:2;
vec3 D=vec3(RC[k],-.18)-P;
return c*.55+vec3(1.,.70,.36)*rm[k]*(.34+.66*max(dot(N,normalize(D)),0.))*1.75/(1.+dot(D,D)*1.15);
}
if(fo>.01&&P.z>0.){
vec3 D=vec3(3.1,1.9,-.2)-P;
c+=vec3(1.,.62,.28)*fo*(rm[0]+rm[1]+rm[2]+rm[3]+rm[4]+rm[5])*.55*(.3+.7*max(dot(N,normalize(D)),0.))/(1.+dot(D,D)*.45);
}
if(P.z>.02){
vec3 S=vec3(${WIN[0].toFixed(2)},2.75,-1.1),D=P-S;
vec2 q=S.xy+D.xy*(-S.z/D.z);
float so=.02+.05*P.z;
float m=bars(q,vec2(${WIN[0]},${WIN[1]}),vec2(${WIN[2]},${WIN[3]}),so);
float mu=1.;
c+=vec3(1.,.60,.20)*win*m*mu*max(dot(N,-normalize(D)),0.)*13./(1.+dot(D,D)*.62);
S=vec3(${DOOR[0]},2.15,-1.3);
D=P-S;
q=S.xy+D.xy*(-S.z/D.z);
m=bars(q,vec2(${DOOR[0]}-(1.-open)*${DOOR[2]},${DOOR[1]}),vec2(${DOOR[2]}*max(open,.001),${DOOR[3]}),so);
c+=vec3(1.,.66,.26)*door*m*max(dot(N,-normalize(D)),0.)*17./(1.+dot(D,D)*.5);
D=vec3(${WIN[0]},${WIN[1]},.12)-P;
c+=vec3(1.,.50,.16)*win*1.15*(.35+.65*max(dot(N,normalize(D)),0.))/(1.+dot(D,D)*1.7);
}
vec3 D=vec3(${LAMP.x},${LAMP.y},${LAMP.z})-P;
c+=vec3(1.,.68,.32)*lamp*1.9*(.25+.75*max(dot(N,normalize(D)),0.))/(1.+dot(D,D)*1.1);
for(int i=0;i<${NB};i++){
if(bulb[i]<.01)continue;
D=bp[i]-P;
c+=vec3(1.,.70,.34)*bulb[i]*.50*(.22+.78*max(dot(N,normalize(D)),0.))/(1.+dot(D,D)*.85);
}
return c;
}`;
// Shared start and end of every material: colour goes to one picture, edges and depth to a second.
export const VS = `out vec3 P,N,O;
out vec2 u;
out float Z;
void main(){
u=uv;
O=position;
vec4 w=modelMatrix*vec4(position,1.);
P=w.xyz;
N=normalize(mat3(modelMatrix)*normal);
vec4 e=viewMatrix*w;
Z=-e.z;
gl_Position=projectionMatrix*e;
}`;
export const OUT = `precision highp float;
in vec3 P,N,O;
in vec2 u;
in float Z;
layout(location=0)out vec4 o0;
layout(location=1)out vec4 o1;
uniform float id;`;
let ids = 0;
// One painted material: a wash of two pigments that pool and thin out, then lit.
export const paint = (a, b = a, { body = '', glow = '', side = T.FrontSide, un = {}, seed = ids + 1 } = {}) =>
  new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    side,
    uniforms: {
      ...L,
      ca: { value: new T.Color(a) },
      cb: { value: new T.Color(b) },
      id: { value: (++ids * 0.37) % 1 },
      sd: { value: seed * 7.3 },
      ...un,
    },
    vertexShader: VS,
    fragmentShader: `${OUT}uniform vec3 ca,cb;
uniform float sd;${un.on ? 'uniform float on;' : ''}${un.mp ? 'uniform sampler2D mp;' : ''}${un.tk ? 'uniform float tk;' : ''}${NOISE}${LIGHT}
void main(){
vec3 n=normalize(N);
if(!gl_FrontFacing)n=-n;
vec2 q=abs(n.y)>.6?P.xz:abs(n.x)>.6?P.zy:P.xy;
float w=fb(q*1.5+sd),g=fb(q*6.+sd*2.),st=no(vec2(q.x*2.3,q.y*17.)+sd);
vec3 c=mix(ca,cb,smoothstep(.3,.72,w));
c*=.74+.38*g+.16*st;
float al=1.,e=0.;
vec3 em=vec3(0.);${body}
c*=lit(P,n);${glow}o0=vec4(c+em,al);
o1=vec4(n.xy*.5+.5,id+e,Z);
}`,
  });
// The hand is never quite straight: every piece leans a little.
export const crook = (o, k = 0.02) => {
  const i = ids + o.position.x * 3;
  o.rotation.z = (rnd(i, 3) - 0.5) * k * 2;
  return o;
};
