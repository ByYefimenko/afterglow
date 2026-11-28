// The panels `afterglow panel <name>` can run.

import context from './context.js'
import files from './files.js'
import footer from './footer.js'
import model from './model.js'
import timeline from './timeline.js'
import tools from './tools.js'

/** @type {Record<string, import('./runtime.js').Panel>} */
export const PANELS = { context, model, tools, timeline, files, footer }
