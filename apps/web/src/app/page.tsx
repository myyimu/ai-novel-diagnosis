"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function HomePage() {
	const router = useRouter();

	useEffect(() => {
		// 新用户第一眼应该是能立刻粘贴正文的诊断页，而不是空书架。
		// 已有书籍的用户从导航进入「我的书籍」。
		router.replace("/diagnose/quick");
	}, [router]);

	return null;
}
