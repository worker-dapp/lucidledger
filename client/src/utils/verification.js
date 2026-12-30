const VERIFICATION_LABELS = {
  manual: 'Manual verification by a supervisor',
  qr: 'QR code clock-in',
  nfc: 'NFC badge clock-in',
};

// The verification methods as saved on a job ("manual,qr"), in words.
export const verificationText = (selected) =>
  selected.split(',').map((key) => VERIFICATION_LABELS[key.trim()] || key.trim()).join(', ');
