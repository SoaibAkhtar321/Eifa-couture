import { requireAdmin } from '@/lib/admin/auth';
import BannerForm from '@/components/admin/banners/BannerForm';

export const metadata = { title: 'New Banner' };

export default async function NewBannerPage() {
  await requireAdmin();
  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-heading text-3xl text-maroon">Add banner</h1>
        <p className="text-ink-muted mt-1">Choose a photo or video, edit the headline and preview your banner.</p>
      </div>

      <BannerForm />
    </div>
  );
}
