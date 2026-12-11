export function stopMediaTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop())
}
