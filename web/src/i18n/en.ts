import { SHARED_EN } from '../../../shared/en.ts';
import components from './en/components.ts';
import core from './en/core.ts';
import views from './en/views.ts';

/** Russian interface text -> English. One file per part of the app, see `web/src/i18n.ts`. */
export const EN: Record<string, string> = { ...SHARED_EN, ...core, ...components, ...views };
