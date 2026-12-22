import { useState } from 'react';
import { api } from '../../api';
import { useI18n } from '../../i18n/translations';
import { StudentProfile } from '../../types';
import { Button, Modal, Toast } from '../ui';

export function StudentOtpModal({
  open,
  onClose,
  onLoggedIn,
}: {
  open: boolean;
  onClose: () => void;
  onLoggedIn: (student: StudentProfile, token: string) => void;
}) {
  const { t } = useI18n();
  const [otpPhone, setOtpPhone] = useState('');
  const [otpName, setOtpName] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError(null);
    try {
      const res = await api.requestStudentOtp(otpPhone);
      setOtpSent(true);
      setDevOtpHint(res.devOtp ?? null);
    } catch (err) {
      setOtpError((err as Error).message);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError(null);
    try {
      const res = await api.verifyStudentOtp(otpPhone, otpCode, otpName || undefined);
      onLoggedIn(res.student, res.token);
      setOtpSent(false);
      setOtpCode('');
      setDevOtpHint(null);
      onClose();
    } catch (err) {
      setOtpError((err as Error).message);
    }
  };

  return (
    <Modal open={open} title={t('studentSignIn')} onClose={onClose}>
      {otpError && <Toast type="error" message={otpError} />}
      {!otpSent ? (
        <form className="stack" onSubmit={handleRequestOtp}>
          <div>
            <label className="label">Mobile Number (10 digits)</label>
            <input
              className="input"
              required
              placeholder="9876543210"
              value={otpPhone}
              onChange={(e) => setOtpPhone(e.target.value)}
            />
          </div>
          <div>
            <label className="label">{t('yourName')}</label>
            <input
              className="input"
              placeholder="e.g. Aarav Sharma"
              value={otpName}
              onChange={(e) => setOtpName(e.target.value)}
            />
          </div>
          <Button type="submit">Send OTP</Button>
        </form>
      ) : (
        <form className="stack" onSubmit={handleVerifyOtp}>
          {devOtpHint && (
            <Toast type="info" message={`Mock SMS OTP (dev/demo): ${devOtpHint}`} />
          )}
          <div>
            <label className="label">Enter 6-digit OTP</label>
            <input
              className="input"
              required
              placeholder="123456"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value)}
            />
          </div>
          <Button variant="green" type="submit">
            Verify &amp; Sign In
          </Button>
        </form>
      )}
    </Modal>
  );
}
