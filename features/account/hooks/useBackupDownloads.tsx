import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, StyleSheet, View } from "react-native";
import type { User } from "firebase/auth";

import { AppText as Text } from "@/components/app-text";
import { bodyFrameDesign, bodyFrameTypography } from "@/constants/app-theme";
import { useAppAppearance } from "@/lib/app-appearance";
import type { restoreCloudBackupToLocal } from "@/lib/cloud-backup";
import { downloadBackupMedia, pendingBackupMedia } from "@/lib/cloud-backup-media";

type Summary = Awaited<ReturnType<typeof restoreCloudBackupToLocal>>;

export function useBackupDownloads(user: User | null, setBusy: (value: boolean) => void) {
  const { palette } = useAppAppearance();
  const running = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");
  const [stopping, setStopping] = useState(false);

  useEffect(() => () => { running.current?.abort(); }, [user?.uid]);

  const cancel = () => {
    running.current?.abort();
    setStopping(true);
  };

  const offerDownload = async (summary?: Summary, projectId?: string) => {
    if (!user || running.current) return;
    const added = summary
      ? `목록에 사진 ${summary.photoCount}장, 영상 ${summary.videoCount}개, 사진 작업 ${summary.imageBundleCount}개와 수치 기록 ${summary.measurementCount}건을 추가했습니다.\n\n`
      : "";
    try {
      const batch = await pendingBackupMedia(user, projectId);
      const total = batch.photos.length + batch.videos.length + batch.works.length;
      const title = summary ? "목록 복원 완료" : "백업 파일 내려받기";
      if (!total) {
        Alert.alert(title, added + "현재 목록에 내려받을 클라우드 전용 파일이 없습니다.");
        return;
      }
      const start = async () => {
        if (running.current) return;
        const controller = new AbortController();
        running.current = controller;
        setBusy(true);
        setStopping(false);
        setProgress(`0 / ${total}건`);
        try {
          const result = await downloadBackupMedia(user, batch, controller.signal,
            (done, count) => setProgress(`${done} / ${count}건`));
          const pending = result.failed + result.remaining;
          Alert.alert(pending ? "일부 파일을 저장하지 못했습니다" : "내려받기 완료",
            `앱 보관함에 ${result.saved}건 저장 · 실패 ${result.failed}건 · 미처리 ${result.remaining}건` +
            (pending ? "\n인터넷 연결과 여유 용량을 확인한 뒤 ‘백업 파일 내려받기’를 다시 눌러 주세요." : ""));
        } catch {
          Alert.alert("내려받기 중단", "로그인한 계정과 인터넷 연결을 확인한 뒤 다시 시도해 주세요.");
        } finally {
          running.current = null;
          setProgress("");
          setBusy(false);
        }
      };
      Alert.alert(title, added +
        `${projectId ? "이 프로젝트" : "전체 목록"}에서 기기에 저장되지 않은 사진 ${batch.photos.length}장, 영상 ${batch.videos.length}개, 사진 작업 ${batch.works.length}개가 있습니다.\n\n` +
        "백업 파일을 앱 보관함에 내려받을까요? 기기 앨범에는 저장하지 않습니다. 데이터 사용량과 여유 공간을 확인해 주세요.",
      [
        { text: "나중에", style: "cancel" },
        { text: "내려받기", onPress: () => { void start(); } }
      ]);
    } catch {
      Alert.alert("파일 목록 확인 필요", added + "내려받을 파일을 확인하지 못했습니다. 계정을 확인한 뒤 다시 시도해 주세요.");
    }
  };

  const downloadDialog = (
    <Modal visible={Boolean(progress)} transparent onRequestClose={cancel}>
      <View style={[styles.container, { backgroundColor: palette.background }]} accessibilityViewIsModal>
        <ActivityIndicator color={palette.text} />
        <Text style={[styles.text, { color: palette.text }]}>
          {stopping ? "현재 항목을 마친 뒤 중지합니다." : "앱 보관함에 내려받는 중"} {progress}
        </Text>
        <Pressable accessibilityRole="button" disabled={stopping} onPress={cancel}
          style={[styles.button, { borderColor: palette.line }]}>
          <Text style={[styles.text, { color: palette.text }]}>{stopping ? "중지 중" : "내려받기 중지"}</Text>
        </Pressable>
      </View>
    </Modal>
  );
  return { offerDownload, downloadDialog };
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 16 },
  button: { borderWidth: bodyFrameDesign.borderWidth, minHeight: bodyFrameDesign.primaryButtonHeight, justifyContent: "center", paddingHorizontal: 16 },
  text: { fontSize: bodyFrameTypography.body, fontWeight: "500", textAlign: "center" }
});
