module.exports = {
  apps: [{
    name: 'ai.api.vintel.io',
    script: './dist/index.js',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '300M',
    // Let in-flight AI calls (up to AI_TIMEOUT_MS) finish on restart/deploy instead of PM2's 1.6s default
    kill_timeout: 60000,
    // PM2 is only used on servers; local dev runs `npm run dev`
    env: {
      NODE_ENV: 'production'
    },
    env_production: {
      NODE_ENV: 'production'
    }
  }]
};
