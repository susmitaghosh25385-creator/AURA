export const LIVE_INPUT_SAMPLE_RATE = 16000;
export const LIVE_OUTPUT_SAMPLE_RATE = 24000;
export const LIVE_CHANNELS = 1;

/**
 * Downsamples mono Float32 samples from inputSampleRate to targetSampleRate
 * (default 16 kHz) and encodes them as signed 16-bit little-endian PCM bytes.
 */
export function downsampleFloat32ToPcm16Bytes(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = LIVE_INPUT_SAMPLE_RATE
): Uint8Array {
  if (input.length === 0 || inputSampleRate <= 0 || targetSampleRate <= 0) {
    return new Uint8Array(0);
  }

  let outputSamples: Float32Array;

  if (inputSampleRate === targetSampleRate) {
    outputSamples = input;
  } else {
    const ratio = inputSampleRate / targetSampleRate;
    const outputLength = Math.max(1, Math.floor(input.length / ratio));
    outputSamples = new Float32Array(outputLength);

    let offsetBuffer = 0;
    for (let i = 0; i < outputLength; i++) {
      const nextOffsetBuffer = Math.min(
        input.length,
        Math.round((i + 1) * ratio)
      );
      if (nextOffsetBuffer <= offsetBuffer) {
        const idx = Math.min(input.length - 1, offsetBuffer);
        outputSamples[i] = input[idx];
      } else {
        let sum = 0;
        for (let j = offsetBuffer; j < nextOffsetBuffer; j++) {
          sum += input[j];
        }
        outputSamples[i] = sum / (nextOffsetBuffer - offsetBuffer);
      }
      offsetBuffer = nextOffsetBuffer;
    }
  }

  const outBytes = new Uint8Array(outputSamples.length * 2);
  const view = new DataView(outBytes.buffer);

  for (let i = 0; i < outputSamples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, outputSamples[i]));
    const int16 =
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, int16, true);
  }

  return outBytes;
}

/**
 * Decodes signed 16-bit little-endian PCM bytes into normalized Float32 [-1, 1].
 */
export function pcm16BytesToFloat32(pcmBytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  const output = new Float32Array(sampleCount);
  const view = new DataView(
    pcmBytes.buffer,
    pcmBytes.byteOffset,
    sampleCount * 2
  );

  for (let i = 0; i < sampleCount; i++) {
    const int16 = view.getInt16(i * 2, true);
    output[i] = int16 < 0 ? int16 / 0x8000 : int16 / 0x7fff;
  }

  return output;
}

/**
 * Encodes raw bytes to Base64 without stack overflow on larger chunks.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Decodes a Base64 string to Uint8Array.
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Computes root-mean-square amplitude in [0, 1] for mic activity meters.
 */
export function computeFloat32Rms(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSquares += samples[i] * samples[i];
  }
  return Math.min(1, Math.sqrt(sumSquares / samples.length));
}
