/* Shared reconnecting WebSocket helper for the overlay and console pages.

   Ported from the bossfight-02 project's public/shared/ws-client.js: the reconnect ladder,
   the "close always follows error" note, and the isOpen() that reads readyState are exactly
   what both pages need, so the file is carried over as the same shape with the global
   renamed TelemetryOverlayWs. The token is in the query string because that is how the hub
   authenticates both roles; nothing here is ever logged, and the console prints the
   overlay URL for the user to copy, so a token stays out of the server's log. */
(function () {
  'use strict';

  function createReconnectingWs(options) {
    const opts = options || {};
    const url = opts.url;
    const onMessage = typeof opts.onMessage === 'function' ? opts.onMessage : function () {};
    const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : function () {};
    const minDelay = typeof opts.minDelay === 'number' ? opts.minDelay : 500;
    const maxDelay = typeof opts.maxDelay === 'number' ? opts.maxDelay : 10000;

    let socket = null;
    let closed = false;
    let attempt = 0;
    let timer = null;

    function clearTimer() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    function scheduleReconnect() {
      if (closed) return;
      const exp = Math.min(maxDelay, minDelay * Math.pow(2, Math.min(attempt, 8)));
      const delay = Math.round(exp * (0.7 + Math.random() * 0.6));
      attempt += 1;
      onStatus('reconnecting', { attempt: attempt, delay: delay });
      clearTimer();
      timer = setTimeout(connect, delay);
    }

    function connect() {
      clearTimer();
      if (closed) return;
      let ws;
      try {
        ws = new WebSocket(url);
      } catch (error) {
        onStatus('closed', { error: String(error) });
        scheduleReconnect();
        return;
      }
      socket = ws;
      onStatus('connecting');

      ws.addEventListener('open', function () {
        if (closed) {
          try { ws.close(); } catch (e) { /* ignore */ }
          return;
        }
        attempt = 0;
        onStatus('open');
      });

      ws.addEventListener('message', function (event) {
        let payload;
        try {
          payload = JSON.parse(event.data);
        } catch (error) {
          return;
        }
        onMessage(payload);
      });

      ws.addEventListener('close', function () {
        if (socket === ws) socket = null;
        if (closed) return;
        onStatus('closed');
        scheduleReconnect();
      });

      ws.addEventListener('error', function () {
        // 'close' always follows; keep this listener so the browser does not log noise.
      });
    }

    connect();

    return {
      close: function () {
        closed = true;
        clearTimer();
        const ws = socket;
        socket = null;
        if (ws) {
          try { ws.close(); } catch (e) { /* ignore */ }
        }
      },
      isOpen: function () {
        return Boolean(socket && socket.readyState === 1);
      },
    };
  }

  window.TelemetryOverlayWs = { createReconnectingWs: createReconnectingWs };
})();
