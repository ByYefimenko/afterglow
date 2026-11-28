// Built-in layouts. Stage 4 adds focus and wall and the user's layout.json.

/** @type {Record<string, import('./layout.js').Node>} */
export const PRESETS = {
  cockpit: {
    split: 'col',
    children: [
      {
        split: 'row',
        children: [
          {
            split: 'col',
            children: [
              { pane: 'context', size: '42%', min: 6 },
              { pane: 'claude', min: 8 },
            ],
          },
          {
            split: 'col',
            size: '32%',
            min: 24,
            max: 44,
            children: [
              { pane: 'model', size: 3 },
              { pane: 'tools', min: 3 },
              { pane: 'timeline', size: 2 },
              { pane: 'files', min: 2 },
            ],
          },
        ],
      },
      { pane: 'footer', size: 1 },
    ],
  },
}

/** What each pane's border says. */
/** @type {Record<string, string>} */
export const TITLES = {
  claude: 'claude',
  context: 'context()',
  model: 'model',
  tools: 'tools',
  timeline: 'timeline',
  files: 'files',
  footer: '',
}
