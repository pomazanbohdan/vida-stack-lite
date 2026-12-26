import { type PairedQualifiedFixture } from './release-retarget-paired.ts';
import { sealedRetargetFixture } from './release-retarget-sealed.ts';
import { withPairProvider } from './release-retarget-provider.ts';
import { operation, version, folder, pending } from './release-retarget-core.ts';

export async function withPairedQualifiedFixture(
  onReady?: (fixture: PairedQualifiedFixture) => Promise<void>,
): Promise<void> {
  const value = await sealedRetargetFixture(true);

  return withPairProvider(value, operation, version, folder, pending, onReady);
}
