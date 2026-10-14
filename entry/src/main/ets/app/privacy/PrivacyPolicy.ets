import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';

export const PRIVACY_POLICY_URL: string = 'https://orcasql-workbench.github.io/privacy/';
export const PRIVACY_POLICY_FILE: string = 'privacy/policy-zh-Hans.txt';
export const PRIVACY_POLICY_REVISION: string =
  'd784e9897ea524360fa70a0dbecb85113e51b0202438a0159fb6d7d27452274f';

export type PrivacyPolicyFingerprint = (text: string) => string;

const POLICY_HEADINGS: string[] = [
  'OrcaSQL Workbench 隐私政策',
  '我们处理哪些数据',
  '数据保存在何处，何时发生传输',
  '设备上的应用工作数据',
  '用户指定的数据库服务器',
  '设备权限与连接安全',
  '第三方组件与用户指定的服务',
  '保留期限与清理方式',
  '您可以管理的工作数据',
  '未成年人相关说明',
  '如何联系我们',
  '政策更新与说明范围'
];

export class PrivacyPolicyParagraph {
  text: string;
  heading: boolean;

  constructor(text: string) {
    this.text = text;
    this.heading = POLICY_HEADINGS.indexOf(text) >= 0;
  }
}

export function fingerprintPrivacyPolicyText(text: string): string {
  const bytes = new util.TextEncoder().encodeInto(text);
  if (bytes.byteLength > 65536) throw new Error('Privacy policy text is too large.');
  const digest = cryptoFramework.createMd('SHA256');
  digest.updateSync({ data: bytes });
  let revision = '';
  for (const byte of digest.digestSync().data) {
    const hex = byte.toString(16);
    revision += hex.length === 1 ? '0' + hex : hex;
  }
  return revision;
}

export function validatePrivacyPolicyText(text: string,
  fingerprint: PrivacyPolicyFingerprint = fingerprintPrivacyPolicyText): void {
  if (text.length === 0 || text.length > 65536 || text.indexOf('\uFFFD') >= 0) {
    throw new Error('Privacy policy text is unavailable or invalid.');
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const paragraphs = normalized.trim().split('\n\n');
  for (const heading of POLICY_HEADINGS) {
    if (paragraphs.indexOf(heading) < 0) throw new Error('Privacy policy is incomplete.');
  }
  const revision = fingerprint(normalized);
  if (revision !== PRIVACY_POLICY_REVISION) throw new Error('Privacy policy revision does not match its text.');
}

export function privacyPolicyParagraphs(text: string,
  fingerprint: PrivacyPolicyFingerprint = fingerprintPrivacyPolicyText): PrivacyPolicyParagraph[] {
  validatePrivacyPolicyText(text, fingerprint);
  const result: PrivacyPolicyParagraph[] = [];
  for (const paragraph of text.replace(/\r\n/g, '\n').trim().split('\n\n')) {
    result.push(new PrivacyPolicyParagraph(paragraph));
  }
  return result;
}
