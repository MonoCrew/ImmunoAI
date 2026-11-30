import { useRef } from 'react';
import { Film, UploadCloud, FileVideo, Play, Trash2, Camera } from 'lucide-react';
import { useSecurity } from '../context/useSecurity';

export const VideoStreamUploadBar = () => {
  const {
    uploadedVideo,
    loadVideoFile,
    clearUploadedVideo,
    activeStreamId,
    setActiveStreamId,
  } = useSecurity();

  const fileInputRef = useRef(null);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      loadVideoFile(file);
    }
  };

  const handlePlayUploaded = () => {
    setActiveStreamId('uploaded_video_stream');
  };

  const handleSwitchToCamera = () => {
    setActiveStreamId('local_device');
  };

  const isVideoPlaying = activeStreamId === 'uploaded_video_stream';

  return (
    <div className="stream-video-upload-bar">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        onChange={handleFileChange}
        style={{ display: 'none' }}
      />

      {!uploadedVideo ? (
        <div className="upload-bar-empty">
          <div className="upload-bar-left">
            <div className="upload-bar-icon-badge">
              <Film size={15} className="text-orange" />
            </div>
            <div className="upload-bar-text">
              <span className="upload-bar-title">Test Video Stream Feed</span>
              <span className="upload-bar-sub">
                Upload surveillance footage (MP4, WebM) to test deep learning stream inference & intrusion detection
              </span>
            </div>
          </div>

          <button
            type="button"
            className="upload-bar-action-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Select video file from your computer"
          >
            <UploadCloud size={14} />
            <span>Upload Test Video</span>
          </button>
        </div>
      ) : (
        <div className="upload-bar-active">
          <div className="upload-bar-left">
            <div className={`upload-bar-icon-badge ${isVideoPlaying ? 'playing' : ''}`}>
              <FileVideo size={16} className={isVideoPlaying ? 'text-green' : 'text-orange'} />
            </div>
            <div className="upload-bar-file-info">
              <div className="file-name-row">
                <span className="upload-file-name" title={uploadedVideo.name}>
                  {uploadedVideo.name}
                </span>
                <span className="upload-file-size">{uploadedVideo.size}</span>
                {isVideoPlaying ? (
                  <span className="stream-active-pill">
                    <span className="pulse-dot-green"></span>
                    Active Stream Feed
                  </span>
                ) : (
                  <span className="stream-loaded-pill">Ready to Stream</span>
                )}
              </div>
            </div>
          </div>

          <div className="upload-bar-actions">
            {!isVideoPlaying ? (
              <button
                type="button"
                className="btn-play-stream"
                onClick={handlePlayUploaded}
                title="Stream this video through the deep learning detection model"
              >
                <Play size={13} fill="currentColor" />
                <span>Play as Stream</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn-switch-camera"
                onClick={handleSwitchToCamera}
                title="Switch back to system camera feed"
              >
                <Camera size={13} />
                <span>Switch to Camera</span>
              </button>
            )}

            <button
              type="button"
              className="btn-change-file"
              onClick={() => fileInputRef.current?.click()}
              title="Upload a different video clip"
            >
              <UploadCloud size={13} />
              <span>Change</span>
            </button>

            <button
              type="button"
              className="btn-clear-video"
              onClick={clearUploadedVideo}
              title="Remove uploaded test video"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
