import { Link } from 'react-router';
import { Notice } from '../components/states.tsx';
import { useTitle } from '../lib/hooks.tsx';

export function NotFoundPage() {
  useTitle('Not found');
  return (
    <Notice title="There is nothing at this address">
      <p>
        Look through the{' '}
        <Link to="/packages" className="link">
          tested packages
        </Link>
        , or{' '}
        <Link to="/" className="link">
          test one yourself
        </Link>
        .
      </p>
    </Notice>
  );
}
