const jobs = new Map<string, string>();

export function captureJobKey(assetId: string, revision: string) {
  return assetId + ':' + revision;
}

export function knownCaptureJobId(asset: { id: string; revision: string }) {
  return jobs.get(captureJobKey(asset.id, asset.revision));
}

export function rememberCaptureJob(asset: { id: string; revision: string }, jobId: string) {
  jobs.set(captureJobKey(asset.id, asset.revision), jobId);
}
