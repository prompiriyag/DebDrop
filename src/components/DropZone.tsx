import { useState } from "react";
import { Upload } from "lucide-react";

export default function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const [over, setOver] = useState(false);

  return (
    <label
      className={`dropzone${over ? " dropzone--over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) onFiles(files);
      }}
    >
      <span className="dropzone__icon" aria-hidden="true">
        <Upload />
      </span>
      <span className="dropzone__text">
        <span className="dropzone__title">Add files to share</span>
        <span className="dropzone__hint">
          <span className="dropzone__hint--pointer">Drop files here or click to choose them. </span>
          <span className="dropzone__hint--touch">Tap to choose files. </span>
          They are sent straight from this device when someone downloads them.
        </span>
      </span>
      <input
        type="file"
        multiple
        aria-label="Choose files to share"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) onFiles(files);
          e.target.value = "";
        }}
      />
    </label>
  );
}
