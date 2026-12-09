import React from 'react';
import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  Presentation,
} from 'lucide-react';
import { DriveItem } from '../types/drive';

interface FileTypeIconProps {
  item: DriveItem;
  className?: string;
}

export const FileTypeIcon: React.FC<FileTypeIconProps> = ({
  item,
  className = 'w-4 h-4 shrink-0',
}) => {
  if (item.isFolder) {
    return <Folder className={`${className} text-blue-600 dark:text-blue-400`} strokeWidth={1.8} />;
  }

  const mime = item.effectiveMimeType;

  if (mime.startsWith('image/') || mime === 'application/vnd.google-apps.drawing') {
    return <FileImage className={`${className} text-sky-600 dark:text-sky-400`} strokeWidth={1.7} />;
  }
  if (mime.startsWith('video/')) {
    return <FileVideo className={`${className} text-indigo-600 dark:text-indigo-400`} strokeWidth={1.7} />;
  }
  if (mime.startsWith('audio/')) {
    return <FileAudio className={`${className} text-teal-600 dark:text-teal-400`} strokeWidth={1.7} />;
  }
  if (
    mime === 'application/vnd.google-apps.spreadsheet' ||
    mime.includes('spreadsheetml') ||
    mime === 'application/vnd.ms-excel' ||
    mime === 'text/csv'
  ) {
    return (
      <FileSpreadsheet
        className={`${className} text-emerald-600 dark:text-emerald-400`}
        strokeWidth={1.7}
      />
    );
  }
  if (
    mime === 'application/vnd.google-apps.presentation' ||
    mime.includes('presentationml') ||
    mime === 'application/vnd.ms-powerpoint'
  ) {
    return (
      <Presentation className={`${className} text-amber-600 dark:text-amber-400`} strokeWidth={1.7} />
    );
  }
  if (
    mime.includes('zip') ||
    mime.includes('rar') ||
    mime.includes('7z') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    mime.includes('compressed')
  ) {
    return (
      <FileArchive className={`${className} text-slate-600 dark:text-slate-400`} strokeWidth={1.7} />
    );
  }
  if (
    mime === 'application/pdf' ||
    mime === 'application/vnd.google-apps.document' ||
    mime.includes('wordprocessingml') ||
    mime === 'application/msword'
  ) {
    return <FileText className={`${className} text-rose-600 dark:text-rose-400`} strokeWidth={1.7} />;
  }
  if (
    mime.includes('json') ||
    mime.includes('javascript') ||
    mime.includes('xml') ||
    mime.includes('html') ||
    mime.includes('css') ||
    mime === 'application/vnd.google-apps.script'
  ) {
    return <FileCode2 className={`${className} text-slate-600 dark:text-slate-400`} strokeWidth={1.7} />;
  }

  return <File className={`${className} text-slate-500 dark:text-slate-400`} strokeWidth={1.7} />;
};
