import Button from '@arcblock/ux/lib/Button';
import Dialog from '@arcblock/ux/lib/Dialog';
import { useLocaleContext } from '@arcblock/ux/lib/Locale/context';
import { isFreeBlocklet } from '@blocklet/meta/lib/util';
import { parseOldPaymentPriceLabel, parsePaymentPriceLabel } from '@blocklet/util';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DoneIcon from '@mui/icons-material/Done';
import Box from '@mui/material/Box';
import ButtonGroup from '@mui/material/ButtonGroup';
import { ButtonProps } from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import copy from 'copy-to-clipboard';
import { ReactNode, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { checkCanLaunch, getBlockletJsonUrl, getLaunchAddress } from '../../libs/util';
import PurchaseDialog from './purchase-dialog';

export interface ILaunchButtonProps extends ButtonProps {
  blocklet: any;
  autocompleteSetters?: {
    setQuery: (query: string) => void;
    setIsOpen: (isOpen: boolean) => void;
  };
  showLaunchCopy?: boolean;
  buttonLabel?: ReactNode;
}

export default function LaunchButton({
  blocklet: meta,
  autocompleteSetters = undefined,
  showLaunchCopy = false,
  buttonLabel,
  loading = null,
  ...props
}: ILaunchButtonProps) {
  const { t, locale } = useLocaleContext();
  const version = meta.blocklet?.specialVersion?.version || meta.version;
  const isFree = isFreeBlocklet(meta);
  const location = useLocation();
  const [showPurchaseDialog, setShowPurchaseDialog] = useState(false);
  const [showTrialDialog, setShowTrialDialog] = useState(false);
  const trialTargetDid = (window.blocklet?.preferences?.launchTrialTargetDid || '').trim();
  const shouldShowTrialModal = Boolean(trialTargetDid && meta?.did === trialTargetDid);
  const trialDays = Number(window.blocklet?.preferences?.launchTrialDays) || 14;
  const monthlyPrice = window.blocklet?.preferences?.launchMonthlyPrice || '$49';
  const trialButtonLabel = window.blocklet?.preferences?.launchTrialButtonLabel || 'I understand, continue';
  const price = parsePaymentPriceLabel(meta?.pricing) || parseOldPaymentPriceLabel(meta.payment?.price || []);
  const [copied, setCopied] = useState(false);

  const onCancelPurchase = () => {
    setShowPurchaseDialog(false);
  };
  const onOpenPurchase = () => {
    setShowPurchaseDialog(true);
  };
  const onOpenTrialDialog = () => {
    setShowTrialDialog(true);
  };
  const onCloseTrialDialog = () => {
    setShowTrialDialog(false);
  };

  const canLaunch = checkCanLaunch(meta);

  const handleCopy = () => {
    copy(getBlockletJsonUrl(meta.did, version));
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 1500);
  };

  const openLaunchAddress = () => {
    window.open(getLaunchAddress(meta.did, location, locale, version), '_blank');
  };

  const handleClickLaunch = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isFree) {
      // 唤出 购买窗口前关闭 autocomplete 的下拉框
      if (typeof autocompleteSetters?.setIsOpen === 'function') {
        autocompleteSetters.setQuery('');
        autocompleteSetters.setIsOpen(false);
      }
      onOpenPurchase();
    } else {
      if (!canLaunch) {
        handleCopy();
        return;
      }
      if (shouldShowTrialModal) {
        onOpenTrialDialog();
      } else {
        openLaunchAddress();
      }
    }
  };

  const onConfirmLaunch = () => {
    onCloseTrialDialog();
    openLaunchAddress();
  };

  const copyContent = copied ? (
    <Tooltip title={t('common.copied')} placement="bottom" arrow open={copied}>
      <DoneIcon sx={{ height: '1rem' }} />
    </Tooltip>
  ) : (
    <ContentCopyIcon sx={{ height: '1rem' }} />
  );

  let launchLabel: ReactNode = t('common.launch');
  if (shouldShowTrialModal) {
    launchLabel = 'Start Trial';
  }
  if (!canLaunch) {
    launchLabel = (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1,
        }}>
        {t('common.copyInstallUrl')}
      </Box>
    );
  }

  const trialDialog = (
    <Dialog title="Start Your Free Trial" open={showTrialDialog} onClose={onCloseTrialDialog} fullWidth>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
        <Box sx={{ color: 'text.secondary' }}>
          Start DeBOS now. You will begin with a free trial and then move to a monthly plan.
        </Box>
        <Box
          sx={{
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: 1,
            overflow: 'hidden',
          }}>
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              px: 2,
              py: 1.25,
              borderBottom: '1px solid',
              borderColor: 'divider',
            }}>
            <Box sx={{ color: 'text.secondary' }}>Today</Box>
            <Box sx={{ fontWeight: 700 }}>$0</Box>
          </Box>
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              px: 2,
              py: 1.25,
              borderBottom: '1px solid',
              borderColor: 'divider',
            }}>
            <Box sx={{ color: 'text.secondary' }}>Free trial</Box>
            <Box sx={{ fontWeight: 700 }}>{`${trialDays} days`}</Box>
          </Box>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', px: 2, py: 1.25 }}>
            <Box sx={{ color: 'text.secondary' }}>After trial</Box>
            <Box sx={{ fontWeight: 700 }}>{`${monthlyPrice} / month`}</Box>
          </Box>
        </Box>
        <Button variant="contained" color="primary" fullWidth onClick={onConfirmLaunch}>
          {trialButtonLabel}
        </Button>
      </Box>
    </Dialog>
  );

  if (showLaunchCopy) {
    return (
      <>
        <ButtonGroup fullWidth variant="outlined" {...(props as any)}>
          <Button onClick={handleClickLaunch}>
            {buttonLabel || (isFree ? launchLabel : `${price}` || t('common.launch'))}
          </Button>
          {canLaunch && showLaunchCopy ? (
            <Button size="small" sx={{ flex: 1 }} onClick={handleCopy}>
              {copyContent}
            </Button>
          ) : null}
        </ButtonGroup>
        {showPurchaseDialog && <PurchaseDialog meta={meta} onCancel={onCancelPurchase} />}
        {trialDialog}
      </>
    );
  }

  return (
    <>
      <Button fullWidth variant="outlined" onClick={handleClickLaunch} loading={loading === true} {...props}>
        {buttonLabel || (isFree ? launchLabel : `${price}` || t('common.launch'))}
      </Button>
      {showPurchaseDialog && <PurchaseDialog meta={meta} onCancel={onCancelPurchase} />}
      {trialDialog}
    </>
  );
}
