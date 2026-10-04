import { application } from '@kit.AbilityKit';
import { resourceManager } from '@kit.LocalizationKit';
import { AppLanguage } from './AppLanguage';

const managers: Map<AppLanguage, resourceManager.ResourceManager> =
  new Map<AppLanguage, resourceManager.ResourceManager>();

export function localizedText(language: AppLanguage, resource: ResourceStr,
  ...args: Array<string | number>): string {
  if (typeof resource === 'string') return resource;
  let manager = managers.get(language);
  if (manager === undefined) {
    const applicationResources = application.getApplicationContext().resourceManager;
    const configuration = applicationResources.getOverrideConfiguration();
    configuration.locale = language;
    manager = applicationResources.getOverrideResourceManager(configuration);
    managers.set(language, manager);
  }
  const parameters: Array<string | number> = [];
  if (args.length > 0) {
    for (const argument of args) parameters.push(argument);
  } else if (resource.params !== undefined) {
    for (let index = 0; index < resource.params.length; index++) {
      const argument: Object = resource.params[index];
      if (typeof argument !== 'string' && typeof argument !== 'number') {
        throw new Error('Localized text requires string or number arguments.');
      }
      parameters.push(argument);
    }
  }
  return manager.getStringSync(resource.id, ...parameters);
}
