import type { Metadata } from "next";
import { NoteScreen } from "@/components/content/note-screen";

export const metadata: Metadata = {
  title: "Nota — Study Notes",
};

export default async function NotePage(props: PageProps<"/notes/[id]">) {
  const { id } = await props.params;
  const searchParams = await props.searchParams;
  const chapterParam = typeof searchParams?.chapter === "string" ? searchParams.chapter : undefined;
  const docParam = typeof searchParams?.doc === "string" ? searchParams.doc : undefined;
  return <NoteScreen id={id} chapterParam={chapterParam} docParam={docParam} />;
}
