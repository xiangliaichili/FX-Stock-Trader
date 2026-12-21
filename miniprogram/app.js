App({
  globalData: {
    appName: 'F/X PROTOCOL',
    version: '1.0.0'
  },
  onLaunch() {
    const E = require('./core/engine.js');
    E.ledSeed();
  }
});
