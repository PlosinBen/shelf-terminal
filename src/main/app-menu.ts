import { app, Menu } from 'electron';
import { buildAppMenuTemplate, type AppMenuActions } from './app-menu-template';

export function buildAppMenu(actions: AppMenuActions): Menu {
  return Menu.buildFromTemplate(buildAppMenuTemplate(actions, process.platform, app.name));
}
