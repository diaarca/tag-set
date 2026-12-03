(() => {
  const ready = new Promise((resolve) => {
    window.addEventListener('message', function connect(event) {
      if (event.data !== 'tagset-android' || event.ports.length !== 1) return;
      window.removeEventListener('message', connect);
      const port = event.ports[0];
      port.onmessage = ({ data }) => window.tagsetReceive?.(JSON.parse(data));
      resolve(port);
    });
  });
  const postMessage = (message) => {
    void ready.then((port) => port.postMessage(JSON.stringify(message)));
  };
  window.tagsetAndroid = { postMessage };
})();
