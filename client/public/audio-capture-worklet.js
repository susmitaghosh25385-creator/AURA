/**
 * AudioWorkletProcessor that captures microphone Float32 audio, downsamples
 * to 16 kHz mono, encodes signed 16-bit little-endian PCM, and emits ~100 ms chunks.
 */
class AuraMicCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._targetSampleRate = 16000;
    this._chunkSamples = 1600; // 100 ms at 16 kHz
    this._sampleBuffer = new Float32Array(this._chunkSamples);
    this._bufferedCount = 0;
    this._muted = false;
    this._residual = new Float32Array(0);

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!data || typeof data !== "object") {
        return;
      }
      if (data.type === "mute") {
        this._muted = Boolean(data.muted);
        if (this._muted) {
          this._bufferedCount = 0;
          this._residual = new Float32Array(0);
        }
      }
    };
  }

  _emitChunk() {
    const byteBuffer = new ArrayBuffer(this._bufferedCount * 2);
    const view = new DataView(byteBuffer);
    let sumSquares = 0;

    for (let i = 0; i < this._bufferedCount; i++) {
      const sample = Math.max(-1, Math.min(1, this._sampleBuffer[i]));
      sumSquares += sample * sample;
      const int16 =
        sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      view.setInt16(i * 2, int16, true);
    }

    const rms = Math.min(1, Math.sqrt(sumSquares / this._bufferedCount));
    this.port.postMessage(
      {
        type: "pcm16",
        buffer: byteBuffer,
        sampleRate: this._targetSampleRate,
        channels: 1,
        rms,
      },
      [byteBuffer]
    );

    this._bufferedCount = 0;
  }

  _pushTargetSample(sample) {
    this._sampleBuffer[this._bufferedCount++] = sample;
    if (this._bufferedCount >= this._chunkSamples) {
      this._emitChunk();
    }
  }

  process(inputs) {
    if (this._muted) {
      return true;
    }

    const inputChannels = inputs[0];
    if (!inputChannels || inputChannels.length === 0) {
      return true;
    }

    const channelCount = inputChannels.length;
    const frameLength = inputChannels[0].length;
    if (frameLength === 0) {
      return true;
    }

    // Mix down to mono if multiple input channels exist
    const mono = new Float32Array(frameLength);
    if (channelCount === 1) {
      mono.set(inputChannels[0]);
    } else {
      for (let i = 0; i < frameLength; i++) {
        let sum = 0;
        for (let ch = 0; ch < channelCount; ch++) {
          sum += inputChannels[ch][i];
        }
        mono[i] = sum / channelCount;
      }
    }

    // sampleRate is provided by AudioWorkletGlobalScope
    if (sampleRate === this._targetSampleRate) {
      for (let i = 0; i < mono.length; i++) {
        this._pushTargetSample(mono[i]);
      }
      return true;
    }

    const combined = new Float32Array(this._residual.length + mono.length);
    combined.set(this._residual, 0);
    combined.set(mono, this._residual.length);

    const ratio = sampleRate / this._targetSampleRate;
    const outputCount = Math.floor(combined.length / ratio);

    let offset = 0;
    for (let i = 0; i < outputCount; i++) {
      const nextOffset = Math.min(combined.length, Math.round((i + 1) * ratio));
      if (nextOffset <= offset) {
        this._pushTargetSample(combined[Math.min(combined.length - 1, offset)]);
      } else {
        let sum = 0;
        for (let j = offset; j < nextOffset; j++) {
          sum += combined[j];
        }
        this._pushTargetSample(sum / (nextOffset - offset));
      }
      offset = nextOffset;
    }

    const remaining = combined.length - offset;
    this._residual =
      remaining > 0 ? combined.slice(offset) : new Float32Array(0);

    return true;
  }
}

registerProcessor("aura-mic-capture-processor", AuraMicCaptureProcessor);
