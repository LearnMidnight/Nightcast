// node --import ./network/threshold/ops/checks/register.mjs network/threshold/ops/checks/duties.check.mjs
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
