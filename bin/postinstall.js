/**
 * bin/postinstall.js — npm postinstall hook
 *
 * 全局安装后提示用户下一步操作
 */

const isGlobal = process.env.npm_config_global === 'true' ||
  (process.env.npm_lifecycle_event === 'postinstall' && !process.env.INIT_CWD?.includes('node_modules'));

if (isGlobal) {
  console.log(`
┌─────────────────────────────────────────────────┐
│                                                 │
│   SuperAgent installed successfully! 🎉         │
│                                                 │
│   Quick start:                                  │
│     1. mkdir my-agent && cd my-agent            │
│     2. superagent init                          │
│     3. Edit .env with your API credentials      │
│     4. superagent                               │
│                                                 │
│   Docs: https://github.com/nodermachine/superagent │
│                                                 │
└─────────────────────────────────────────────────┘
`);
}
