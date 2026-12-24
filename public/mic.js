// Runs beside the page, on the sound itself: hands each bit of it over as it comes in.
registerProcessor(
  "mic",
  class extends AudioWorkletProcessor {
    process([input]) {
      if (input[0]) this.port.postMessage(input[0].slice());
      return true;
    }
  },
);
