// File Description: a film made of stars: each star leaves its place in the sky and becomes one dot of the picture.
// Inputs and outputs: group, mesh helper, video texture, shape, dots across and down, crop -> a film that can be placed and shown.
// Used by: editor/front/src/opening.js.
import { T, LIN, ramp, rnd } from './kit.js';
import { L, NOISE, OUT, VS } from './paint.js';
// Build one star film inside the group FG.
export function starFilm(FG, add, v, FA, NX, NY, CROP) {
  const FF = new T.Group();
  FG.add(FF);
  const SN = NX * NY;
  const sg0 = new T.BufferGeometry();
  const hp = new Float32Array(SN * 3);
  const tu = new Float32Array(SN * 2);
  for (let i = 0; i < SN; i++) {
    hp.set([rnd(i, 1 + FA) * 2 - 1, rnd(i, 2 + FA) * 2 - 1, rnd(i, 3)], i * 3);
    tu.set([((i % NX) + 0.5) / NX, (((i / NX) | 0) + 0.5) / NY], i * 2);
  }
  sg0.setAttribute('position', new T.BufferAttribute(hp, 3));
  sg0.setAttribute('uv', new T.BufferAttribute(tu, 2));
  const FU = {
    k: { value: 0 },
    v: { value: v.t },
    hf: { value: new T.Vector2(1, 1) },
    span: { value: new T.Vector2(1, 1) },
    off: { value: new T.Vector2() },
    cell: { value: 8 },
    time: L.time,
  };
  const dots = new T.Points(
    sg0,
    new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      transparent: true,
      depthWrite: false,
      uniforms: FU,
      vertexShader: `uniform float k,cell,time;
uniform vec2 hf,span,off;
uniform sampler2D v;
out vec3 c;
out float a;${LIN}${NOISE}void main(){
vec2 x=uv;
float t=clamp(k*1.55-position.z*.55,0.,1.);
t=t*t*(3.-2.*t);
vec2 h=position.xy*span-off,g=(uv*2.-1.)*hf;
vec2 m=mix(h,g,t);
float sw=sin(t*3.14159);
m+=vec2(-(g-h).y,(g-h).x)*sw*.22*(position.z>.5?1.:-.6);
vec3 fc=lin(texture(v,${CROP}).rgb);
c=mix(vec3(1.3,1.22,1.02),fc,smoothstep(.55,1.,t));
a=smoothstep(0.,.10,k)*(position.z>.35?1.:smoothstep(.0,.5,t))*(1.-smoothstep(.96,1.,k));
vec4 e=modelViewMatrix*vec4(m,0.,1.);
gl_Position=projectionMatrix*e;
gl_PointSize=mix(cell*(.18+.38*position.z*position.z),cell*1.5,smoothstep(.45,1.,t));
}`,
      fragmentShader:
        'precision highp float;in vec3 c;in float a;layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;void main(){float d=length(gl_PointCoord-.5);float s=1.-smoothstep(.34,.5,d);if(s*a<.01)discard;o0=vec4(c,s*a);o1=vec4(0.);}',
    }),
  );
  FF.add(dots);
  dots.frustumCulled = false;
  dots.renderOrder = 2;
  const full = add(
    new T.PlaneGeometry(1, 1),
    new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      transparent: true,
      depthWrite: false,
      uniforms: { v: FU.v, o: { value: 0 }, id: { value: 0 } },
      vertexShader: VS,
      fragmentShader: `${OUT}uniform sampler2D v;
uniform float o;${LIN}${NOISE}void main(){
vec2 x=u;
vec3 c=lin(texture(v,${CROP}).rgb);
vec2 e=min(u,1.-u)*vec2(${FA.toFixed(3)},1.);
float a=smoothstep(0.,.008,min(e.x-.030*fb(vec2(u.y*26.,2.)),e.y-.022*fb(vec2(u.x*30.,7.)))+.006);
o0=vec4(c*1.04,a*o);
o1=vec4(0.);
}`,
    }),
    0,
    0,
    0,
    FF,
  );
  full.renderOrder = 3;
  return {
    FF,
    FU,
    FA,
    NY,
    v,
    dots,
    full,
    // Place it: centre and half height, in units of the film plane.
    put(x, y, hy, sx, sy, cell) {
      FF.position.set(x, y, 0);
      FU.hf.value.set(hy * FA, hy);
      FU.off.value.set(x, y);
      FU.span.value.set(sx, sy);
      FU.cell.value = cell;
      full.scale.set(hy * FA * 2, hy * 2, 1);
    },
    // k from 0 to 1: stars leave their places, then the film itself takes over.
    show(k) {
      FU.k.value = k;
      dots.visible = k > 0;
      full.material.uniforms.o.value = ramp(k, 0.74, 1);
      full.visible = k > 0.7;
    },
  };
}
