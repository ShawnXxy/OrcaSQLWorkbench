import campaignRecoveryDeviceTest from './CampaignRecoveryDevice.test';
import largeGridDeviceTest from './LargeGridDevice.test';
import workspaceDeviceTest from './WorkspaceDevice.test';

export default function sqlEditorDeviceTests(): void {
  campaignRecoveryDeviceTest();
  largeGridDeviceTest();
  workspaceDeviceTest();
}
