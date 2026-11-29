export type NoiseMode = "off" | "white" | "pink" | "brown";

const WORKLET_CODE = `
class AmbientNoiseProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = "off";
    this.b0 = 0; this.b1 = 0; this.b2 = 0; this.b3 = 0; this.b4 = 0; this.b5 = 0; this.b6 = 0;
    this.lastOut = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.mode) this.mode = e.data.mode;
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const ch0 = out[0];
    const ch1 = out[1] || ch0;
    for (let i = 0; i < ch0.length; i++) {
      let sample = 0;
      const white = Math.random() * 2 - 1;
      if (this.mode === "white") {
        sample = white * 0.22;
      } else if (this.mode === "pink") {
        this.b0 = 0.99886 * this.b0 + white * 0.0555179;
        this.b1 = 0.99332 * this.b1 + white * 0.0750759;
        this.b2 = 0.96900 * this.b2 + white * 0.1538520;
        this.b3 = 0.86650 * this.b3 + white * 0.3104856;
        this.b4 = 0.55000 * this.b4 + white * 0.5329522;
        this.b5 = -0.7616 * this.b5 - white * 0.0168980;
        sample = (this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + white * 0.5362) * 0.045;
        this.b6 = white * 0.115926;
      } else if (this.mode === "brown") {
        const brown = (this.lastOut + 0.02 * white) / 1.02;
        this.lastOut = brown;
        sample = brown * 0.85;
      }
      ch0[i] = sample;
      if (ch1 !== ch0) ch1[i] = sample * 0.98;
    }
    return true;
  }
}
registerProcessor("ambient-noise-processor", AmbientNoiseProcessor);
`;

class NoiseSynthesizer {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private currentMode: NoiseMode = "off";
  private volume = 0.35;

  async setState(mode: NoiseMode, playing: boolean, volume = this.volume) {
    this.currentMode = mode;
    this.volume = volume;
    const shouldPlay = playing && mode !== "off";

    if (!shouldPlay) {
      if (this.gain && this.ctx) {
        this.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.06);
      }
      return;
    }

    if (!this.ctx) {
      this.ctx = new AudioContext();
      const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);

      this.node = new AudioWorkletNode(this.ctx, "ambient-noise-processor", {
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 0;
      this.node.connect(this.gain);
      this.gain.connect(this.ctx.destination);
    }

    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }

    this.node?.port.postMessage({ mode: this.currentMode });
    if (this.gain) {
      this.gain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.08);
    }
  }
}

export const noiseSynth = new NoiseSynthesizer();
