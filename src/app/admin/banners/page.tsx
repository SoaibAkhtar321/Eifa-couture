import { requireAdmin } from '@/lib/admin/auth';
import Link from 'next/link';

import { listBanners } from '@/lib/data/banners';
import BannerTable from '@/components/admin/banners/BannerTable';
import HeroMediaManagementCard from '@/components/admin/banners/HeroMediaManagementCard';

export const metadata = { title: 'Banners' };

export default async function AdminBannersPage() {
  await requireAdmin();
  const { data: banners, error } = await listBanners();

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-heading text-3xl text-maroon">Banners</h1>
          <p className="text-ink-muted mt-1">
            {(banners ?? []).length} banner{(banners ?? []).length === 1 ? '' : 's'}
          </p>
        </div>
        <Link
          href="/admin/banners/new"
          className="rounded-lg bg-maroon px-5 py-2.5 text-sm font-medium text-ivory transition hover:bg-maroon/90"
        >
          Add another banner
        </Link>
      </div>

      <HeroMediaManagementCard banners={banners} error={error} />

      <section className="space-y-3">
        <h2 className="font-heading text-xl text-maroon">Saved banners</h2>
        <p className="text-sm text-ink-muted">Keep different banners for future collections. The homepage shows the first active banner in its scheduled period, based on priority.</p>
        <BannerTable rows={banners ?? []} error={error} />
      </section>
    </div>
  );
}
