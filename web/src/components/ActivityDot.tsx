import type { Activity } from '../../../shared/types.ts';
import { ACTIVITY_LABEL } from '../format.ts';

export function ActivityDot({ activity }: { activity: Activity }) {
  return <span className={`adot adot-${activity}`} role="img" aria-label={ACTIVITY_LABEL[activity]} title={ACTIVITY_LABEL[activity]} />;
}
