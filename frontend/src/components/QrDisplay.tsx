import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrDisplay({ value, size = 160 }: { value: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, { width: size, margin: 1 })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [value, size]);

  if (!dataUrl) {
    return <div className="qr-placeholder">Generating QR…</div>;
  }

  return <img src={dataUrl} alt={`QR ${value}`} width={size} height={size} className="qr-image" />;
}
