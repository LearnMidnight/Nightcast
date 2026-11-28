// Points duties.mjs's imports of common.mjs and threshold.mjs at the stand-ins, so plain node can check it.
export async function resolve(spec, ctx, next) {
  if (spec === './common.mjs' && ctx.parentURL?.endsWith('/duties.mjs')) return { url: new URL('./stub-common.mjs', import.meta.url).href, shortCircuit: true };
  if (spec === './threshold.mjs' && ctx.parentURL?.endsWith('/duties.mjs')) return { url: new URL('./stub-threshold.mjs', import.meta.url).href, shortCircuit: true };
  return next(spec, ctx);
}
