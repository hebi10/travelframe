export type ReferencePhotoMode = "first" | "latest";
export type ProjectSaveMode = "cloud" | "local_cloud" | "local_only" | "app_only";

export type BodyProject = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  targetPhotoCount: number;
  referenceMode: ReferencePhotoMode;
  coverPhotoId?: string;
  saveMode?: ProjectSaveMode;
  cloudResumeMode?: "cloud" | "local_cloud";
  archived: boolean;
};
