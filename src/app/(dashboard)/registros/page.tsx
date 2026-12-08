"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RequestsBoard } from "@/components/registros/requests-board";
import { RatesEditor } from "@/components/registros/rates-editor";
import {
  ConsentsTable,
  ConversationsTable,
  CustomersTable,
  ErrorsTable,
} from "@/components/registros/record-lists";

const TABS = ["requests", "conversations", "rates", "customers", "consents", "errors"] as const;
type Tab = (typeof TABS)[number];

function isTab(v: string | null): v is Tab {
  return !!v && (TABS as readonly string[]).includes(v);
}

// useSearchParams needs a Suspense boundary for the production build
// (see settings/page.tsx).
export default function RegistrosPage() {
  return (
    <Suspense fallback={null}>
      <RegistrosInner />
    </Suspense>
  );
}

function RegistrosInner() {
  const t = useTranslations("Registros");
  const router = useRouter();
  const searchParams = useSearchParams();
  const raw = searchParams.get("tab");
  const tab: Tab = isTab(raw) ? raw : "requests";

  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("title")}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>

      <Tabs
        value={tab}
        onValueChange={(v) => router.replace(`/registros?tab=${v}`, { scroll: false })}
        className="mt-6"
      >
        <div className="overflow-x-auto">
          <TabsList>
            {TABS.map((id) => (
              <TabsTrigger key={id} value={id}>
                {t(`tabs.${id}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="requests" className="mt-4">
          <RequestsBoard />
        </TabsContent>
        <TabsContent value="conversations" className="mt-4">
          <ConversationsTable />
        </TabsContent>
        <TabsContent value="rates" className="mt-4">
          <RatesEditor />
        </TabsContent>
        <TabsContent value="customers" className="mt-4">
          <CustomersTable />
        </TabsContent>
        <TabsContent value="consents" className="mt-4">
          <ConsentsTable />
        </TabsContent>
        <TabsContent value="errors" className="mt-4">
          <ErrorsTable />
        </TabsContent>
      </Tabs>
    </div>
  );
}
