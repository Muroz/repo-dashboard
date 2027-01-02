// The only way to open the Fetch on refresh help. The Settings hint and every
// card fetch error render this link, so they all open the one dialog that
// FetchHelpProvider holds (ADR-0038 clause 3).

import { useContext } from 'react';
import { FetchHelpContext, type FetchHelpContextValue } from './FetchHelpDialog';
import { Button } from './patterns/Button';

export function useFetchHelp(): FetchHelpContextValue {
  const value = useContext(FetchHelpContext);
  if (value === null) throw new Error('FetchHelpLink must be used inside FetchHelpProvider');
  return value;
}

export function FetchHelpLink() {
  const { open } = useFetchHelp();
  return (
    <Button
      variant="quiet"
      size="small"
      data-testid="fetch-help-link"
      onClick={(event) => open(event.currentTarget)}
    >
      How to set up git access
    </Button>
  );
}
