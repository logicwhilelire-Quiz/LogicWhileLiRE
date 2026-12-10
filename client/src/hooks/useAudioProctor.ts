interface AudioProctorOptions {
  enabled: boolean;
  thresholdDb?: number;
  cooldownMs?: number;
  onAudioSpike: (peakDb: number) => void;
}

/**
 * Sound and microphone noise detection is disabled platform-wide per examination policy.
 */
export function useAudioProctor(_options: AudioProctorOptions) {
  return {
    stopAudio: () => {},
  };
}
