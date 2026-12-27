/* Client for DsInputBridge, an optional helper program that runs on the TV and
 * reaches the parts of a Bluetooth DualSense a web app cannot: touchpad, motion
 * sensors, PS button, battery, adaptive triggers and lights. It can also switch
 * the TV's Game Mode on. See chiaki-for-samsung-tv/dualsense-bridge (AGPL-3.0).
 *
 * Without the helper nothing here has any effect.
 */
window.DualSenseHelper = (function() {
  'use strict';

  var URL = 'http://127.0.0.1:8196';
  var POLL_MS = 16, RETRY_MS = 1000, ABSENT_RETRY_MS = 5000;
  var NO_FINGER = { id: -1, x: 0, y: 0 };
  var NO_EFFECT = '0000000000000000000000'; // mode 0 and its 10 parameters

  var status = {
    connected: false,   // the helper answers
    pad: false,         // and it sees a DualSense
    battery: null,      // percent, null if unknown
    gameMode: 'off',    // off | on | unavailable
    psDown: false,
    touchClick: false
  };
  var session = null;   // the running stream's poll loop
  var onStatusChange = null;

  function request(method, path, body, done) {
    var xhr = new XMLHttpRequest(), finished = false;
    function finish(text) {
      if (finished) return;
      finished = true;
      done(text);
    }
    xhr.onload = function() { finish(xhr.status === 200 ? xhr.responseText : null); };
    xhr.onerror = xhr.ontimeout = xhr.onabort = function() { finish(null); };
    try {
      xhr.open(method, URL + path, true);
      xhr.timeout = 1500;
      // No Content-Type: a JSON one would need a CORS preflight, which the
      // helper does not answer. It reads the body either way.
      xhr.send(body);
    } catch (e) { finish(null); }
  }

  // Returns the parsed state, or null if the helper did not answer.
  function readStatus(text) {
    var s = null;
    try { s = text && JSON.parse(text); } catch (e) {}
    var before = status.connected + '|' + status.pad + '|' + status.gameMode;
    status.connected = !!s;
    var pct = s && s.battery ? s.battery.pct : -1;
    status.battery = pct >= 0 ? pct : null;
    status.pad = !!s && !!(s.touchpadConnected || s.motionConnected || s.hidMode || pct >= 0);
    status.gameMode = s && s.gameMode || 'off';
    status.touchClick = !!s && !!s.touchClick;
    status.psDown = !!s && !!(s.ps && s.ps.down);
    if (onStatusChange && before !== status.connected + '|' + status.pad + '|' + status.gameMode)
      onStatusChange(status);
    return s;
  }

  // One look at the helper, without asking it to do anything.
  function check() {
    if (session) return;
    request('GET', '/state', null, function(text) {
      if (!session) readStatus(text);
    });
  }

  // options: gameMode, clickOnly (send fingers only while the pad is pressed).
  // onInput(touch0, touch1, motion): motion is null if there is nothing new.
  // onPs(): the PS button was pressed.
  function start(options, onInput, onPs) {
    stop();
    var me = session = { timer: null };
    var lastPsCount = null, lastSeq = null, lastStamp = null, clock = 0, sending = false;

    // The helper's clock wraps and can stand still, and the motion tracker turns
    // a wrong step into a wrong orientation.
    function motionClock(stamp) {
      var step = lastStamp === null ? 0 : stamp - lastStamp;
      lastStamp = stamp;
      clock = (clock + (step > 0 && step < 500000 ? step : POLL_MS * 1000)) % 4294967296;
      return clock;
    }

    // Let go of the touchpad and stop any rotation.
    function release() {
      lastSeq = lastStamp = null;
      if (sending) onInput(NO_FINGER, NO_FINGER,
        { gyroX: 0, gyroY: 0, gyroZ: 0, accelX: 0, accelY: 1, accelZ: 0, timestampUs: motionClock(0) });
      lastStamp = null;
      sending = false;
    }

    function handle(s) {
      if (!s) { lastPsCount = null; release(); return; }
      if (s.ps && typeof s.ps.count === 'number') {
        if (lastPsCount !== null && s.ps.count > lastPsCount) onPs();
        lastPsCount = s.ps.count;
      }
      if (!status.pad) { release(); return; }
      var touches = options.clickOnly && !s.touchClick ? [] : s.touches || [];
      var motion = null, m = s.motion;
      // Some TV kernels report zeros for everything; gravity is never zero.
      if (m && s.seq !== lastSeq && (m.accelX || m.accelY || m.accelZ))
        motion = { gyroX: m.gyroX, gyroY: m.gyroY, gyroZ: m.gyroZ,
          accelX: m.accelX, accelY: m.accelY, accelZ: m.accelZ,
          timestampUs: motionClock(m.timestampUs || 0) };
      lastSeq = s.seq;
      sending = true;
      onInput(touches[0] || NO_FINGER, touches[1] || NO_FINGER, motion);
    }

    // While these requests keep coming, the helper keeps the PS button away from
    // the TV's own menu and, with gm, keeps Game Mode on. It undoes both about
    // 2.5 s after they stop.
    var path = '/state?grab=1' + (options.gameMode ? '&gm=1' : '');
    var seen = status.connected;
    (function poll() {
      request('GET', path, null, function(text) {
        if (session !== me) return;
        var s = readStatus(text);
        if (s) seen = true;
        try { handle(s); } finally {
          me.timer = setTimeout(poll, s ? POLL_MS : seen ? RETRY_MS : ABSENT_RETRY_MS);
        }
      });
    })();
  }

  function stop() {
    if (!session) return;
    clearTimeout(session.timer);
    session = null;
    status.psDown = status.touchClick = false;
    if (!status.pad) return;
    // Otherwise the last trigger resistance and light bar colour stay on.
    send('/trigger', { left: NO_EFFECT, right: NO_EFFECT });
    send('/led', { r: 0, g: 0, b: 0 });
  }

  // Games can change these faster than the helper answers: only the newest value
  // waits, so they never queue up or arrive out of order.
  var output = {};      // path -> { next: value waiting to be sent, or null }
  function send(path, value) {
    if (output[path]) { output[path].next = value; return; }
    var slot = output[path] = { next: null };
    request('POST', path, JSON.stringify(value), function() {
      delete output[path];
      if (slot.next) send(path, slot.next);
    });
  }
  function sendInSession(path, value) {
    if (session && status.pad) send(path, value);
  }

  return {
    status: status,
    check: check,
    start: start,
    stop: stop,
    setTriggers: function(left, right) { sendInSession('/trigger', { left: left, right: right }); },
    setLightBar: function(r, g, b) { sendInSession('/led', { r: r, g: g, b: b }); },
    setPlayer: function(index) { sendInSession('/player', { index: index }); },
    onStatusChange: function(cb) { onStatusChange = cb; }
  };
})();
