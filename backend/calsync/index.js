// Calendari esterni: i tre connettori facoltativi sul motore comune.
const engine = require('./engine');
engine.register(require('./outlook'));
engine.register(require('./google'));
engine.register(require('./caldav'));
module.exports = engine;
