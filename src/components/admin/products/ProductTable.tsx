'use client';

import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { useState, useTransition } from 'react';
import Image from 'next/image';

import { ActiveToggle, SectionToggles } from '@/components/admin/products/SectionToggles';
import DataTable, { type DataTableColumn } from '@/components/admin/DataTable';
import { TextField, SelectField } from '@/components/admin/FormField';
import { MIN_PRODUCT_IMAGES } from '@/lib/admin/validation';
import { formatPrice } from '@/lib/utils';
import type { DbCategory } from '@/types/database';
import type { ProductListRow } from '@/lib/admin/products-read';

interface ProductTableProps {
  rows: ProductListRow[];
  totalCount: number;
  page: number;
  pageSize: number;
  categories: DbCategory[];
  currentParams: Record<string, string | undefined>;
  error: string | null;
}

const SORT_OPTIONS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'updated', label: 'Recently updated' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'price', label: 'Price, low to high' },
];

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

export default function ProductTable({
  rows,
  totalCount,
  page,
  pageSize,
  categories,
  currentParams,
  error,
}: ProductTableProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [searchInput, setSearchInput] = useState(currentParams.q ?? '');

  function updateParams(updates: Record<string, string | null>) {
    const next = new URLSearchParams(searchParams.toString());
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === '') {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    });
    // any filter change resets pagination
    if (!('page' in updates)) next.delete('page');

    startTransition(() => {
      router.push(`${pathname}?${next.toString()}`);
    });
  }

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    updateParams({ q: searchInput.trim() || null });
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const columns: DataTableColumn<ProductListRow>[] = [
    {
      key: 'thumbnail',
      header: '',
      className: 'w-16',
      render: (row) => (
        <div className="h-12 w-12 overflow-hidden rounded-md bg-beige/60">
          {row.primary_image_url ? (
            <Image
              src={row.primary_image_url}
              alt={row.name}
              width={48}
              height={48}
              className="h-full w-full object-cover"
            />
          ) : null}
        </div>
      ),
    },
    {
      key: 'name',
      header: 'Name',
      render: (row) => (
        <div>
          <p className="font-medium text-charcoal">{row.name}</p>
          <p className="text-xs text-ink-muted">{row.slug}</p>
          {row.image_count < MIN_PRODUCT_IMAGES && (
            <p className="mt-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
              Needs more photos ({row.image_count} of {MIN_PRODUCT_IMAGES})
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Category',
      render: (row) => row.category_name ?? <span className="text-ink-muted">—</span>,
    },
    {
      key: 'price',
      header: 'Price',
      render: (row) => (
        <div>
          <p>{formatPrice(row.price)}</p>
          {row.compare_at_price ? (
            <p className="text-xs text-ink-muted line-through">{formatPrice(row.compare_at_price)}</p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'active',
      header: 'Store',
      render: (row) => <ActiveToggle productId={row.id} initial={row.is_active} />,
    },
    {
      key: 'sections',
      header: 'Homepage sections',
      render: (row) => (
        <SectionToggles
          productId={row.id}
          initial={{
            is_featured: row.is_featured,
            is_best_seller: row.is_best_seller,
            is_new_arrival: row.is_new_arrival,
          }}
        />
      ),
    },
    {
      key: 'stock',
      header: 'Stock',
      render: (row) => (
        <span className={row.total_stock <= 5 ? 'font-medium text-amber-700' : ''}>
          {row.total_stock} {row.variant_count > 0 ? `(${row.variant_count} variants)` : ''}
        </span>
      ),
    },
    {
      key: 'updated',
      header: 'Updated',
      render: (row) => new Date(row.updated_at).toLocaleDateString('en-IN'),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-charcoal/10 bg-ivory p-4">
        <form onSubmit={handleSearchSubmit} className="flex w-full min-w-0 items-end gap-2 sm:w-auto sm:flex-1">
          <div className="min-w-0 flex-1">
            <TextField label="Find a product" placeholder="Enter product name"
              value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          </div>
          <button type="submit" className="min-h-11 rounded-md bg-maroon px-4 text-sm font-semibold text-ivory hover:bg-maroon-dark">Search</button>
        </form>

        <div className="w-full sm:w-48">
          <SelectField
            label="Category"
            value={currentParams.category ?? ''}
            onChange={(e) => updateParams({ category: e.target.value || null })}
            options={[{ value: '', label: 'All categories' }, ...categories.map((c) => ({ value: c.id, label: c.name }))]}
          />
        </div>

        <div className="w-full sm:w-40">
          <SelectField
            label="Status"
            value={currentParams.status ?? ''}
            onChange={(e) => updateParams({ status: e.target.value || null })}
            options={STATUS_OPTIONS}
          />
        </div>

        <div className="w-full sm:w-48">
          <SelectField
            label="Sort by"
            value={currentParams.sort ?? 'newest'}
            onChange={(e) => updateParams({ sort: e.target.value || null })}
            options={SORT_OPTIONS}
          />
        </div>

        <label className="flex items-center gap-2 pb-2.5 text-sm text-ink-soft">
          <input
            type="checkbox"
            checked={currentParams.featured === '1'}
            onChange={(e) => updateParams({ featured: e.target.checked ? '1' : null })}
            className="h-4 w-4 rounded border-charcoal/30"
          />
          Featured only
        </label>

        <label className="flex items-center gap-2 pb-2.5 text-sm text-ink-soft">
          <input
            type="checkbox"
            checked={currentParams.lowStock === '1'}
            onChange={(e) => updateParams({ lowStock: e.target.checked ? '1' : null })}
            className="h-4 w-4 rounded border-charcoal/30"
          />
          Low stock only
        </label>
        <button type="button" className="min-h-11 rounded-md border border-charcoal/30 px-4 text-sm font-medium text-ink hover:bg-cream"
          onClick={() => { setSearchInput(''); updateParams({ q: null, category: null, status: null, sort: null, featured: null, lowStock: null }); }}>
          Clear filters
        </button>
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        isLoading={isPending}
        error={error}
        emptyMessage="No products match these filters."
        onRowClick={(row) => router.push(`/admin/products/${row.id}/edit`)}
      />

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-ink-muted">
          <p>
            Page {page} of {totalPages}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => updateParams({ page: String(page - 1) })}
              className="rounded-md border border-charcoal/20 px-3 py-1.5 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => updateParams({ page: String(page + 1) })}
              className="rounded-md border border-charcoal/20 px-3 py-1.5 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
