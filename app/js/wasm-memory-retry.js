/* Retry when the TV refuses the memory for the WebAssembly core.
 *
 * Shared memory is reserved up front at its maximum size (WASM_MEM_MAX in
 * wasm/CMakeLists.txt), and a TV can answer with a RangeError, for example when
 * the previous run's memory has not been freed yet. Try smaller maximums first,
 * then reload the page a few times. The initial size never changes.
 *
 * From chiaki-for-samsung-tv (AGPL-3.0). Must load before the core's script.
 */
(function(global) {
  'use strict';

  var MB = 1024 * 1024, PAGE = 65536;
  var SMALLER_MB = [384, 320, 256, 192, 160, 128];
  var RELOAD_DELAYS_MS = [1500, 4000, 8000];

  var WA = global.WebAssembly;
  if (!WA || !WA.Memory) return;
  var NativeMemory = WA.Memory;

  function report(text) {
    if (global.__ctReport) global.__ctReport('memory', text);
  }

  // Returns true if the page is going to reload.
  function scheduleReload() {
    try {
      var last = parseInt(sessionStorage.getItem('wasmMemoryReloadAt') || '0', 10);
      var tries = parseInt(sessionStorage.getItem('wasmMemoryReloads') || '0', 10);
      if (Date.now() - last > 60000) tries = 0;
      if (tries >= RELOAD_DELAYS_MS.length) return false;
      sessionStorage.setItem('wasmMemoryReloadAt', String(Date.now()));
      sessionStorage.setItem('wasmMemoryReloads', String(tries + 1));
      setTimeout(function() { location.reload(); }, RELOAD_DELAYS_MS[tries]);
      return true;
    } catch (e) {
      return false; // the tries cannot be counted, so a reload could loop
    }
  }

  function Memory(desc) {
    try {
      return new NativeMemory(desc);
    } catch (e) {
      if (!desc || !desc.shared || !(e instanceof RangeError)) throw e;
      var wantedMb = desc.maximum * PAGE / MB;
      for (var i = 0; i < SMALLER_MB.length; i++) {
        var pages = SMALLER_MB[i] * MB / PAGE;
        if (pages >= desc.maximum || pages < desc.initial) continue;
        try {
          var memory = new NativeMemory({ initial: desc.initial, maximum: pages, shared: true });
          report('TV refused ' + wantedMb + ' MB, using ' + SMALLER_MB[i] + ' MB');
          return memory;
        } catch (e2) { /* try the next size */ }
      }
      var reloading = scheduleReload();
      // After the rethrown error has been reported, so that this stays on screen.
      // The splash only shows messages that contain 'failed' (_onModuleStatus).
      setTimeout(function() {
        report(reloading ? 'Load failed: the TV is low on memory. Trying again\u2026'
          : 'Load failed: not enough free memory on the TV. Unplug the TV for a minute, then open the app again.');
      }, 0);
      throw e;
    }
  }
  Memory.prototype = NativeMemory.prototype;
  WA.Memory = Memory;
})(typeof self !== 'undefined' ? self : this);
