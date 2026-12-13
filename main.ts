// SPDX-License-Identifier: MIT
// Dip-and-bounce paper bot for the make.fun pumpfun-replay competition.
// Run by the grader as `node main.ts`; the SDK shim is vendored in vendor/.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const onBatch = createStrategy(DEFAULT_PARAMS);

await runBot({ onBatch });
