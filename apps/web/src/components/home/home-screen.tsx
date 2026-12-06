"use client";

import { isOnboarded, type MeResponse, type Progress } from "@loopedu/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AccountMenu } from "@/components/auth/account-menu";
import { LEVEL_LABEL, SECTION_LABEL } from "@/components/practice/player-state";
import { AlertIcon, Banner, Button, EmptyState, Logo, Skeleton, Tag, buttonClass, cardClass, cx } from "@/components/shared";
import { ApiRequestError } from "@/lib/api";
import { getMe } from "@/lib/auth";
import { getProgress } from "@/lib/practice";
import { HistoryRow } from "./history-row";

type Loaded = { me: MeResponse; progress: Progress };

const OVERDUE_CARD = "rounded-md border-[1.5px] border-warning-line bg-warning-subtle p-4";

const dayMonth = (localDate: string) => `${localDate.slice(8, 10)}/${localDate.slice(5, 7)}`;

function Stats({ progress }: { progress: Progress }) {
  const { streak, usage } = progress;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Tag tone={streak.current > 0 ? "celebrate" : "neutral"}>
        {streak.current > 0 ? `Chuỗi ${streak.current} ngày` : "Chưa có chuỗi"}
      </Tag>
      {streak.current > 0 && !streak.studiedToday && <span className="type-caption text-fg-secondary">Học hôm nay để giữ chuỗi</span>}
      <Tag tone="neutral">
        Còn {usage.remaining}/{usage.limit} lượt chấm
      </Tag>
      <span className="sr-only">Lượt chấm đặt lại ngày {dayMonth(usage.resetsOn)}</span>
    </div>
  );
}

/** Home (F07): ôn đến hạn, bài hôm nay, streak, lượt chấm còn lại và các lần gần đây. */
export function HomeScreen() {
  const router = useRouter();
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    () =>
      Promise.all([getMe(), getProgress()])
        .then(([me, progress]) => {
          if (!isOnboarded(me.profile)) return router.replace("/onboarding");
          setData({ me, progress });
        })
        .catch((err: unknown) => {
          if (err instanceof ApiRequestError && err.code === "UNAUTHORIZED") router.replace("/login");
          else setFailed(true);
        }),
    [router],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const retry = () => {
    setFailed(false);
    void load();
  };

  const name = data?.me.profile.preferredName ?? data?.me.profile.displayName;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-reading flex-col gap-6 px-4 py-4">
      <header className="flex items-center justify-between gap-3">
        <Link href="/" aria-label="LoopEdu, trang giới thiệu" className="flex min-h-11 items-center">
          <Logo name="horizontal" width={120} />
        </Link>
        <AccountMenu />
      </header>

      <main className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <h1 className="type-h1 text-heading">{name ? `Chào ${name}` : "Chào bạn"}</h1>
          {data && <Stats progress={data.progress} />}
        </div>

        {failed && (
          <Banner tone="error" title="Chưa tải được trang chủ" action={<Button variant="outline" size="s" onClick={retry}>Thử lại</Button>}>
            Kiểm tra mạng rồi thử lại. Lịch ôn của bạn không bị ảnh hưởng.
          </Banner>
        )}

        {!data && !failed && (
          <div aria-busy="true" aria-label="Đang tải trang chủ" className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-20 w-full" />
            ))}
          </div>
        )}

        {data && (
          <>
            <section aria-labelledby="due-title" className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <h2 id="due-title" className="type-title text-heading">
                  Ôn đến hạn{data.progress.due.total > 0 ? ` (${data.progress.due.total})` : ""}
                </h2>
                {data.progress.due.total > data.progress.due.items.length && (
                  <Link href="/reviews" className={buttonClass({ variant: "ghost", size: "s" })}>
                    Xem tất cả
                  </Link>
                )}
              </div>
              {data.progress.due.items.length === 0 ? (
                <EmptyState loopi="happy" title="Hôm nay không có bài ôn" description="Luyện một đề mới để có lịch ôn sau 3, 7 và 21 ngày." />
              ) : (
                <ul className="flex flex-col gap-2">
                  {data.progress.due.items.map((t) => (
                    <li key={t.id}>
                      <Link
                        href={`/reviews/${t.id}`}
                        className={cx(t.daysOverdue > 0 ? OVERDUE_CARD : cardClass, "flex min-h-14 items-center justify-between gap-3 hover:border-primary")}
                      >
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="type-label truncate text-heading">{t.questionSet.topic.name}</span>
                          <span className="type-caption text-fg-secondary">{SECTION_LABEL[t.questionSet.sectionCode]}</span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <Tag tone="brand">{t.milestoneDays ? `D+${t.milestoneDays}` : "Ôn thêm"}</Tag>
                          {t.daysOverdue > 0 && (
                            <Tag tone="warning" icon={<AlertIcon />}>
                              Quá hạn {t.daysOverdue} ngày
                            </Tag>
                          )}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="today-title" className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <h2 id="today-title" className="type-title text-heading">
                  Bài hôm nay
                </h2>
                <Link href="/practice" className={buttonClass({ variant: "primary", size: "s" })}>
                  Chọn đề luyện
                </Link>
              </div>
              {data.progress.todaySets.length === 0 ? (
                <p className="type-body text-fg-secondary">Bạn đã làm hết đề hiện có của lộ trình này. Đề mới sẽ sớm có.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {data.progress.todaySets.map((s) => (
                    <li key={s.id}>
                      <Link href={`/practice/${s.id}`} className={cx(cardClass, "flex min-h-14 items-center justify-between gap-3 hover:border-primary")}>
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="type-label truncate text-heading">{s.topic.name}</span>
                          <span className="type-caption text-fg-secondary">{SECTION_LABEL[s.sectionCode]}</span>
                        </span>
                        <Tag tone="neutral">{LEVEL_LABEL[s.difficulty]}</Tag>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {data.progress.recent.length > 0 && (
              <section aria-labelledby="recent-title" className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <h2 id="recent-title" className="type-title text-heading">
                    Gần đây
                  </h2>
                  <Link href="/history" className={buttonClass({ variant: "ghost", size: "s" })}>
                    Lịch sử
                  </Link>
                </div>
                <ul className="flex flex-col gap-2">
                  {data.progress.recent.map((i) => (
                    <HistoryRow key={`${i.kind}-${i.id}`} item={i} />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
