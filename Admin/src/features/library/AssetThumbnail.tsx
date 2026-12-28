import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../../api/client';
import { thumbnailLoader } from './thumbnailLoader';

const TYPE_LABELS: Record<Asset['type'], string> = { model: 'Model', image: 'Image', audio: 'Audio' };

export function AssetThumbnail({ asset }: { asset: Asset }) {
  const container = useRef<HTMLDivElement>(null);
  const objectUrlRef = useRef<string | undefined>(undefined);
  const [objectUrl, setObjectUrl] = useState<string | undefined>(undefined);
  const [failedUrl, setFailedUrl] = useState<string | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const url = asset.thumbnailUrl;

  const replaceObjectUrl = (next: string | undefined) => {
    const previous = objectUrlRef.current;
    objectUrlRef.current = next;
    setObjectUrl(next);
    if (previous && previous !== next) URL.revokeObjectURL(previous);
  };

  useEffect(
    () => () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = undefined;
      }
    },
    [],
  );

  useEffect(() => {
    if (!url) {
      setFailedUrl(undefined);
      setVisible(false);
      replaceObjectUrl(undefined);
      return;
    }
    setFailedUrl(undefined);
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    if (visible) return;
    const element = container.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [url, visible]);

  useEffect(() => {
    if (!url || !visible || failedUrl === url) return;
    const controller = new AbortController();
    let active = true;
    thumbnailLoader
      .load(url, controller.signal)
      .then(blob => {
        if (!active) return;
        // Keep the previous picture visible until the replacement has been fetched.
        replaceObjectUrl(URL.createObjectURL(blob));
      })
      .catch(() => {
        if (active && !controller.signal.aborted) setFailedUrl(url);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [url, visible, failedUrl]);

  const failed = Boolean(url) && failedUrl === url;
  const shownUrl = url && objectUrl ? objectUrl : undefined;
  const state = !url ? 'placeholder' : failed && !objectUrl ? 'failed' : objectUrl ? 'loaded' : 'loading';
  return (
    <div ref={container} className="asset-thumbnail" data-testid="asset-thumbnail" data-state={state} data-placeholder={asset.type}>
      {shownUrl ? (
        <img src={shownUrl} alt="" />
      ) : (
        <span className="thumbnail-placeholder" aria-hidden="true">
          {TYPE_LABELS[asset.type]}
        </span>
      )}
    </div>
  );
}
