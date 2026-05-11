import { ErrorFallback } from '@arcblock/ux/lib/ErrorBoundary';
import { useRequest } from 'ahooks';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useListContext } from '../../contexts/list';
import useStoreApi from '../../hooks/use-store-api';
import constant from '../../libs/constant';
import Loading from '../loading';
import Banner from './banner';
import BlockletsSection from './section';

export default function Explore() {
  const { get } = useStoreApi();
  const { t } = useListContext();

  const {
    data: sections = [],
    error,
    loading,
  } = useRequest<{ type: string; blocklets: IBlockletMeta[] }[], any>(async () => {
    const data = await get(constant.explorePath);
    return Array.isArray(data) ? data : [];
  });

  if (error) {
    return <ErrorFallback error={new Error(`Failed to fetch blocklets from ${constant.explorePath}`)} />;
  }

  return loading ? (
    <Loading mt={15} />
  ) : (
    <>
      <Banner />
      <Box sx={{ mt: 3, mb: 1, maxWidth: 560 }}>
        <Typography component="h1" variant="h2" sx={{ mb: 1 }}>
          Apps you launch. Workspaces you own.
        </Typography>
        <Typography sx={{ color: 'text.secondary', fontSize: 16, lineHeight: 1.55 }}>
          Welcome to the next generation of cloud software. Own your data, shape your interface, and run like an
          executive.
        </Typography>
      </Box>
      {sections.map((section) =>
        section.blocklets?.length > 0 ? (
          <BlockletsSection
            key={section.type}
            type={section.type}
            title={t(`explore.${section.type}`)}
            blocklets={section.blocklets}
          />
        ) : null
      )}
    </>
  );
}
