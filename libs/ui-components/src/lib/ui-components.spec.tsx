import { render } from '@testing-library/react';

import CollaborativePlatformUiComponents from './ui-components';

describe('CollaborativePlatformUiComponents', () => {
  it('should render successfully', () => {
    const { baseElement } = render(<CollaborativePlatformUiComponents />);
    expect(baseElement).toBeTruthy();
  });
});
