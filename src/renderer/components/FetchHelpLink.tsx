// The only way to open the Fetch on refresh help. The Settings hint and every
// card fetch error render this link, so they all open the one dialog that
// FetchHelpProvider holds (ADR-0038 clause 3).

import * as stylex from '@stylexjs/stylex';
import { useContext } from 'react';
import { controlStyles } from './controlStyles';
import { FetchHelpContext, type FetchHelpContextValue } from './FetchHelpDialog';

export function useFetchHelp(): FetchHelpContextValue {
  const value = useContext(FetchHelpContext);
  if (value === null) throw new Error('FetchHelpLink must be used inside FetchHelpProvider');
  return value;
}

export function FetchHelpLink() {
  const { open } = useFetchHelp();
  return (
    <button
      type="button"
      data-testid="fetch-help-link"
      onClick={(event) => open(event.currentTarget)}
      {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing)}
    >
      How to set up git access
    </button>
  );
}
