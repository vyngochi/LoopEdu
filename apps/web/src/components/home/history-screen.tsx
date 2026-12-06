"use client";

import type { HistoryItem } from "@loopedu/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeftIcon, Banner, Button, EmptyState, Skeleton, buttonClass } from "@/components/shared";
import { ApiRequestError } from "@/lib/api";
import { listHistory } from "@/lib/practice";
import { HistoryRow } from "./history-row";

const PAGE_SIZE = 20;

/** Lịch sử luyện tập: các phiên luyện và lượt ôn đã hoàn thành, mới nhất trước. */
export function HistoryScreen() {
  const router = useRouter();
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(
    (offset: number) =>
      listHistory(PAGE_SIZE, offset).then(
        (page) => {
          setItems((prev) => (offset === 0 ? page.items : [...(prev ?? []), ...page.items]));
          setTotal(page.total);
        },
        (err: unknown) => {
          if (err instanceof ApiRequestError && err.code === "UNAUTHORIZED") router.replace("/login");
          else setFailed(true);
        },
      ),
    [router],
  );

  useEffect(() => {
    void fetchPage(0);
  }, [fetchPage]);

  const retry = () => {
    setFailed(false);
    void fetchPage(items?.length ?? 0);
  };

  async function more() {
    setLoadingMore(true);
    await fetchPage(items?.length ?? 0);
    setLoadingMore(false);
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-reading flex-col gap-6 px-4 py-4">
      <header>
        <Link href="/home" className={buttonClass({ variant: "ghost", size: "s" })}>
          <ArrowLeftIcon className="size-5" />
          Trang chủ
        </Link>
      </header>

      <main className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h1 className="type-h1 text-heading">Lịch sử</h1>
          {items && total > 0 && <p className="type-body text-fg-secondary">{total} lần đã hoàn thành</p>}
        </div>

        {failed && (
          <Banner tone="error" title="Chưa tải được lịch sử" action={<Button variant="outline" size="s" onClick={retry}>Thử lại</Button>}>
            Kiểm tra mạng rồi thử lại.
          </Banner>
        )}

        {!items && !failed && (
          <div aria-busy="true" aria-label="Đang tải lịch sử" className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        )}

        {items && items.length === 0 && (
          <EmptyState
            loopi="notes"
            title="Chưa có lần luyện nào"
            description="Hoàn thành một phiên luyện, nó sẽ hiện ở đây."
            action={
              <Link href="/practice" className={buttonClass({ variant: "primary" })}>
                Chọn đề luyện
              </Link>
            }
          />
        )}

        {items && items.length > 0 && (
          <ul className="flex flex-col gap-2">
            {items.map((i) => (
              <HistoryRow key={`${i.kind}-${i.id}`} item={i} />
            ))}
          </ul>
        )}

        {items && items.length < total && (
          <Button variant="outline" fullWidth loading={loadingMore} onClick={() => void more()}>
            {loadingMore ? "Đang tải…" : "Xem thêm"}
          </Button>
        )}
      </main>
    </div>
  );
}
