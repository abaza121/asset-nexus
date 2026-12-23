import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../../api/client';
import { thumbnailLoader } from './thumbnailLoader';

const TYPE_LABELS: Record<Asset['type'], string> = { model: 'Model', image: 'Image', audio: 'Audio' };

export function AssetThumbnail({ asset, version = 0 }: { asset: Asset; version?: number }) {
  const container = useRef<HTMLDivElement>(null);
  const [objectUrl, setObjectUrl] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setObjectUrl(previous => {
      if (previous) URL.revokeObjectURL(previous);
      return undefined;
    });
    setFailed(false);
    if (!asset.thumbnailUrl) {
      setVisible(false);
      return;
    }
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    setVisible(false);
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
  }, [asset.thumbnailUrl, version]);

  useEffect(() => {
    if (!asset.thumbnailUrl || !visible || failed) return;
    const controller = new AbortController();
    let active = true;
    let created: string | undefined;
    thumbnailLoader
      .load(asset.thumbnailUrl, controller.signal)
      .then(blob => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
      })
      .catch(() => {
        if (active && !controller.signal.aborted) setFailed(true);
      });
    return () => {
      active = false;
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [visible, asset.thumbnailUrl, failed, version]);

  const state = !asset.thumbnailUrl ? 'placeholder' : failed ? 'failed' : objectUrl ? 'loaded' : 'loading';
  return (
    <div ref={container} className="asset-thumbnail" data-testid="asset-thumbnail" data-state={state} data-placeholder={asset.type}>
      {objectUrl ? (
        <img src={objectUrl} alt="" />
      ) : (
        <span className="thumbnail-placeholder" aria-hidden="true">
          {TYPE_LABELS[asset.type]}
        </span>
      )}
    </div>
  );
}
