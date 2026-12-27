// File Description: turns the plain 3D scene into a painting: wet paint that follows the pointer, a soft glow, ink lines, paper and a ragged edge.
// Inputs and outputs: renderer, scene, camera, pointer -> the finished picture on the canvas.
// Used by: editor/front/src/opening.js.
import { T } from './kit.js';
import { L, NOISE } from './paint.js';
// Prepare the passes for one renderer.
export function picture(r) {
  // Wet paint: the pointer drags pigment, which slowly settles back.
  const mk = (w, h, o = {}) => new T.WebGLRenderTarget(w, h, { type: T.HalfFloatType, ...o });
  let G0;
  let W0 = mk(256, 160);
  let W1 = mk(256, 160);
  const fsc = new T.Scene();
  const fq = new T.Mesh(new T.PlaneGeometry(2, 2));
  fsc.add(fq);
  fq.frustumCulled = false;
  const fcam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const FV = 'out vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}';
  const wet = new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    depthTest: false,
    uniforms: { a: { value: null }, m: { value: new T.Vector4() }, asp: { value: 1.6 } },
    vertexShader: FV,
    fragmentShader: `precision highp float;
in vec2 u;
out vec4 o;
uniform sampler2D a;
uniform vec4 m;
uniform float asp;
void main(){
vec4 p=texture(a,u);
p=texture(a,u-p.xy*.05);
vec2 e=vec2(1./256.,1./160.);
vec4 b=(texture(a,u+vec2(e.x,0.))+texture(a,u-vec2(e.x,0.))+texture(a,u+vec2(0.,e.y))+texture(a,u-vec2(0.,e.y)))*.25;
p=mix(p,b,.12)*vec4(.982,.982,.975,1.);
vec2 d=(u-m.xy)*vec2(asp,1.);
float g=exp(-dot(d,d)*190.);
p.xy+=m.zw*g*1.3;
p.z+=g*min(length(m.zw)*22.,.3);
p.xy=clamp(p.xy,-1.,1.);
p.z=min(p.z,1.);
o=p;
}`,
  });
  // The glow: only the bright parts, small, blurred twice.
  const B0 = mk(240, 150);
  const B1 = mk(240, 150);
  const blur = new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    depthTest: false,
    uniforms: { a: { value: null }, d: { value: new T.Vector2() }, cut: { value: 0 } },
    vertexShader: FV,
    fragmentShader: `precision highp float;
in vec2 u;
out vec4 o;
uniform sampler2D a;
uniform vec2 d;
uniform float cut;
void main(){
vec3 c=vec3(0.);
if(cut>0.){
for(int i=0;i<16;i++){
vec2 f=(vec2(float(i%4),float(i/4))-1.5)/4./vec2(240.,150.);
c+=min(max(texture(a,u+f).rgb-cut,0.),1.4)/16.;
}
}
else for(int i=-9;i<=9;i++){
float g=exp(-float(i*i)/26.);
c+=texture(a,u+d*float(i)).rgb*g/9.;
}
o=vec4(c,1.);
}`,
  });
  const pass = (m, to, u) => {
    Object.entries(u).forEach(([k, v]) => (m.uniforms[k].value = v));
    fq.material = m;
    r.setRenderTarget(to);
    r.render(fsc, fcam);
  };
  const post2 = new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    depthTest: false,
    uniforms: {
      a: { value: null },
      b: { value: null },
      w: { value: null },
      gl: { value: null },
      res: { value: new T.Vector2() },
      px: { value: 1 },
      time: L.time,
      boil: L.boil,
      dawn: { value: 0 },
      nt: { value: 0 },
      flat0: { value: 0 },
      grow: { value: 0 },
      org: { value: new T.Vector2() },
      rim: { value: 0 },
      wk: { value: 1 },
    },
    vertexShader: FV,
    fragmentShader: `precision highp float;
in vec2 u;
out vec4 o;
uniform sampler2D a,b,w,gl;
uniform vec2 res,org;
uniform float px,time,boil,grow,rim,wk,dawn,nt,flat0;${NOISE}
void main(){
vec2 p=u*res/px;
vec4 wt=texture(w,u);
vec2 q=u-wt.xy*.055;
// The hand shakes a little; edges run along the grain of the paper.
vec2 wob=vec2(fb(p*.022+boil)-.48,fb(p*.022+40.+boil)-.48)*7.+vec2(no(p*.21)-.5,no(p*.21+9.)-.5)*2.2;
wob*=wk;
vec2 e=px/res;
q+=wob*e;
vec3 c=texture(a,q).rgb;
vec4 g=texture(b,q);
float lw=(.75+.75*no(p*.03+boil));
vec4 g1=texture(b,q+vec2(e.x,0.)*lw),g2=texture(b,q+vec2(0.,e.y)*lw),g3=texture(b,q-vec2(e.x,0.)*lw),g4=texture(b,q-vec2(0.,e.y)*lw);
float dz=max(max(abs(g1.w-g.w),abs(g2.w-g.w)),max(abs(g3.w-g.w),abs(g4.w-g.w))),di=max(max(abs(g1.z-g.z),abs(g2.z-g.z)),max(abs(g3.z-g.z),abs(g4.z-g.z))),dn=max(length(g1.xy-g3.xy),length(g2.xy-g4.xy));
float near=1.-smoothstep(16.,30.,g.w);
float ink=max(max(smoothstep(.25,.6,dz),smoothstep(.05,.10,di)),smoothstep(.34,.60,dn))*near;
ink*=smoothstep(.24,.46,no(p*.055+20.)+.12);
c=mix(c,vec3(.035,.018,.05),ink*.86);
// Lamps bleed into the wet paper.
c+=texture(gl,q).rgb*(.55+.45*fb(p*.03));
c=c/(1.+max(max(c.r,c.g),c.b)*.24)*1.16;
c=pow(max(c,0.),vec3(1./2.2));
// Morning: an arch of light climbs over the sky; behind it the night is paper, and the far hills turn pale.
vec3 pap=mix(vec3(.957,.937,.890),vec3(.059,.102,.302),nt);
float inn=0.;
if(dawn>0.){
float hx=(u.x-.5);
float e2=u.y-(dawn*2.05-.42-hx*hx*1.55)-(fb(p*.008+2.)-.45)*.12;
inn=smoothstep(.012,-.012,e2);
float sk=smoothstep(50.,56.,g.w),hl=smoothstep(30.,36.,g.w)*(1.-sk);
vec3 mor=mix(pap,mix(vec3(1.,.80,.52),vec3(.16,.22,.55),nt),.55*smoothstep(.62,.22,u.y+.10*(fb(p*.006)-.5)));
vec3 day=mix(c,mix(mor,c*1.15,.38),hl);
day=mix(day,mor,sk);
day=mix(day,c,nt);
c=mix(c,day,inn);
float bn=smoothstep(0.,.06,dawn)*(1.-smoothstep(.93,1.,dawn)),gr2=.82+.36*fb(p*.03);
vec3 k1=mix(vec3(.46,.27,.62),vec3(.20,.28,.72),nt),k2=mix(vec3(.96,.42,.34),vec3(.36,.55,.92),nt),k3=mix(vec3(1.,.76,.30),vec3(.78,.86,1.),nt);
c=mix(c,k1*gr2,bn*.80*exp(-pow((e2-.155)/.075,2.)));
c=mix(c,k2*gr2,bn*.95*exp(-pow((e2-.085)/.045,2.)));
c=mix(c,k3*gr2,bn*exp(-pow((e2-.032)/.034,2.)));
c=mix(c,vec3(1.,.975,.90),bn*exp(-pow((e2+.012)/.030,2.)));
}
// Paper: grain, granulation, wet sheen, and a ragged painted edge.
float gr=no(p*.9)*.5+no(p*.45+7.)*.5,pg=fb(p*.012+3.);
c*=1.+(gr-.5)*.15+(pg-.5)*.10;
c+=wt.z*vec3(.025,.05,.085)*(.6+.8*no(p*.06));
float side=min(min(p.x,res.x/px-p.x),min(p.y,res.y/px-p.y));
vec2 lr=vec2(min(p.x,res.x/px-p.x),min(p.y,res.y/px-p.y));
float sx=step(res.x/px*.5,p.x),best=-99.;
for(int k=-1;k<=1;k++){
float sp=mix(15.,27.,rim),R=sp*.92,rw=floor(p.y/sp)+float(k),dy=p.y-(rw+.5)*sp+(h1(vec2(rw,sx+4.))-.5)*sp*.4;
if(abs(dy)<R)best=max(best,lr.x-h1(vec2(rw,sx+1.))*34.*rim-(R-sqrt(R*R-dy*dy))*.8);
}
best+=(no(vec2(p.y*.3,p.x*.05))-.5)*4.;
float tb=fb(vec2(p.x*.02,9.))*26.+no(vec2(p.x*.09,2.))*3.-8.;
float ed=min(best-4.*rim,lr.y-tb*rim-3.*rim);
float d=length((u-org)*vec2(res.x/res.y,1.)),gw=grow*2.5-d-.62*(fb(p*.0065+5.)-.4)-.14*(fb(p*.03)-.5);
float al=smoothstep(-.4,1.2,ed)*smoothstep(0.,.018,gw);
float dry=(1.-smoothstep(0.,5.,ed))*.32*rim+(1.-smoothstep(0.,.10,gw))*.45;
c*=1.-dry*.6;
al=max(al,flat0);
pap*=1.+(gr-.5)*.07;
o=vec4(mix(pap,c,al),1.);
}`,
  });

  return {
    uniforms: post2.uniforms,
    // Fit every pass to the window; rim says how ragged the paper edge is.
    resize(W, H, px, aspect, rim) {
      G0?.dispose();
      G0 = mk(W, H, { count: 2, samples: 4 });
      post2.uniforms.res.value.set(W, H);
      post2.uniforms.px.value = px;
      post2.uniforms.rim.value = rim;
      wet.uniforms.asp.value = aspect;
    },
    // Drag pigment along with the pointer.
    stir(x, y, dx, dy) {
      wet.uniforms.m.value.set(x, y, dx, dy);
      pass(wet, W1, { a: W0.texture });
      [W0, W1] = [W1, W0];
    },
    // Draw the scene, blur its glow and put everything on paper.
    draw(scene, cam) {
      r.setRenderTarget(G0);
      r.clear();
      r.render(scene, cam);
      pass(blur, B0, { a: G0.textures[0], cut: 0.8 });
      blur.uniforms.d.value.set(1 / 240, 0);
      pass(blur, B1, { a: B0.texture, cut: 0 });
      blur.uniforms.d.value.set(0, 1 / 150);
      pass(blur, B0, { a: B1.texture });
      pass(post2, null, { gl: B0.texture, a: G0.textures[0], b: G0.textures[1], w: W0.texture });
    },
  };
}
