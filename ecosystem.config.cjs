// PM2 process file. Secrets stay in .env, which the process loads from this directory.
// No tokens belong in this file.

module.exports = {
  apps: [
    {
      name: "grokbot-wechat-bridge",
      script: "dist/index.js",
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_restarts: 50,
      exp_backoff_restart_delay: 1000,
      kill_timeout: 10000,
      time: true,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
