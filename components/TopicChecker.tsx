import React, { useState, useEffect } from 'react';
import { AlertCircle, CheckCircle, User, Presentation, Sparkles, Globe, MapPin, TrendingUp, Lightbulb } from 'lucide-react';
import { analyzeTopicTrends } from '../services/gemini'; // Import hàm mới
import { Topic } from '../types';

const FIELDS = [
  "Tất cả các lĩnh vực",
  "Khoa học giáo dục và đào tạo giáo viên",  
  "Ngôn ngữ, văn học và văn hóa Việt Nam",
  "Ngôn ngữ, văn học và văn hóa nước ngoài",
  "Ngôn ngữ học",
  "Lịch sử Việt Nam",
  "Lịch sử thế giới",
  "Khoa học xã hội và hành vi",  
  "Khoa học sự sống",
  "Khoa học tự nhiên",
  "Toán và thống kê",
  "Máy tính và công nghệ thông tin"
];

export const TopicChecker: React.FC = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const [source, setSource] = useState<'internal' | 'google'>('internal');
  const [selectedField, setSelectedField] = useState(FIELDS[0]);
  const [results, setResults] = useState<Topic[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  // --- THÊM STATE MỚI ---
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [trendAnalysis, setTrendAnalysis] = useState<any>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const handleAnalyzeTrends = async () => {
    if (!searchTerm.trim()) return;
    setIsAnalyzing(true);
    setTrendAnalysis(null);
    setAnalysisError(null);
    try {
      const data = await analyzeTopicTrends(searchTerm);
      setTrendAnalysis(data);
    } catch (e: any) {
      console.error("Lỗi khi phân tích xu hướng:", e);
      const rawMsg = String(e?.message || '');
      if (rawMsg.includes('429') || rawMsg.includes('quota') || rawMsg.includes('RESOURCE_EXHAUSTED')) {
        setAnalysisError('Đã vượt giới hạn hạn mức (quota) hiện tại của API tìm kiếm Gemini (lỗi 429). Vui lòng thử lại sau hoặc kiểm tra/chọn API key có bật thanh toán trong Settings > Secrets.');
      } else if (rawMsg.includes('403') || rawMsg.includes('PERMISSION_DENIED') || rawMsg.includes('API_KEY_INVALID')) {
        setAnalysisError('API key chưa hợp lệ hoặc chưa đủ quyền. Vui lòng kiểm tra lại trong Settings > Secrets.');
      } else {
        setAnalysisError(rawMsg || "Không thể phân tích xu hướng lúc này. Vui lòng thử lại sau.");
      }
    } finally {
      setIsAnalyzing(false);
    }
  };
  // ----------------------
  const [topics, setTopics] = useState<Topic[]>([]);

  // Fetch dữ liệu từ Google Sheet khi chọn internal
  useEffect(() => {
    if (source === 'internal') {
      setTrendAnalysis(null);
      const fetchTopics = async () => {
        try {
          // 1. Try Google Sheet Gviz endpoint
          const gvizRes = await fetch(
            'https://docs.google.com/spreadsheets/d/1mjZfKOJW_4C_jcadBFFECwa1squ90bj1q3nIVLRXlUM/gviz/tq?tqx=out:json&sheet=tendetai'
          ).catch(() => null);

          if (gvizRes && gvizRes.ok) {
            const rawGviz = await gvizRes.text();
            // Google viz returns `/*O_o*/ google.visualization.Query.setResponse({...});`
            const jsonMatch = rawGviz.match(/setResponse\((.*)\);/s);
            if (jsonMatch && jsonMatch[1]) {
              const parsed = JSON.parse(jsonMatch[1]);
              const table = parsed?.table;
              if (table && Array.isArray(table.rows)) {
                const colLabels = (table.cols || []).map((c: any) => String(c?.label || '').trim().toUpperCase());
                const findCol = (names: string[], fallbackIdx: number) => {
                  const found = colLabels.findIndex((label: string) => names.includes(label));
                  return found >= 0 ? found : fallbackIdx;
                };
                const mshvIdx = findCol(['MSHV', 'MA_HV', 'MAHV'], 0);
                const nameIdx = findCol(['TENDETAI', 'TEN_DE_TAI', 'TEN DE TAI'], 1);
                const dateIdx = findCol(['NGAYBAOVE', 'NGAY_BV', 'NGAY BAO VE'], 2);
                const diemIdx = findCol(['DIEM_BV', 'DIEM', 'DIEMBAOVE'], 3);
                const fieldIdx = findCol(['LINHVUC', 'LINH_VUC', 'LINH VUC'], 4);

                const mapped: Topic[] = table.rows.map((r: any, index: number) => {
                  const cells = r.c || [];
                  const mshvVal = cells[mshvIdx]?.v ?? '';
                  const nameVal = cells[nameIdx]?.v ?? '';
                  const dateCell = cells[dateIdx];
                  const dateVal = dateCell?.f || dateCell?.v || null;
                  const rawDiem = cells[diemIdx]?.v;
                  const parsedDiem = rawDiem !== null && rawDiem !== undefined && rawDiem !== '' ? parseFloat(String(rawDiem)) : NaN;
                  const diemVal = Number.isNaN(parsedDiem) ? null : parsedDiem;
                  const fieldVal = cells[fieldIdx]?.v || 'Chưa phân loại';
                  return {
                    id: index + 1,
                    name: String(nameVal || '').normalize('NFC').trim(),
                    author: String(mshvVal || '').trim(),
                    score: diemVal,
                    date: dateVal ? String(dateVal) : null,
                    status: dateVal ? 'Đã bảo vệ' : 'Đang thực hiện',
                    field: String(fieldVal).normalize('NFC').trim()
                  };
                }).filter((t: Topic) => t.name.length > 0);

                if (mapped.length > 0) {
                  setTopics(mapped);
                  return;
                }
              }
            }
          }

          // 2. Fallback to gsx2json
          const res = await fetch(
            'https://gsx2json.com/api?id=1mjZfKOJW_4C_jcadBFFECwa1squ90bj1q3nIVLRXlUM&sheet=tendetai'
          ).catch(() => null);

          if (res && res.ok) {
            const rawText = await res.text();
            let data: any = {};
            try { data = JSON.parse(rawText); } catch { data = { rows: [] }; }

            if (data && Array.isArray(data.rows) && data.rows.length > 0) {
              const mapped: Topic[] = data.rows.map((row: any, index: number) => ({
                id: index + 1,
                name: row.TENDETAI || '',
                author: row.MSHV || '',
                score: row.DIEM_BV ? parseFloat(row.DIEM_BV) : null,
                date: row.NGAYBAOVE || null,
                status: row.NGAYBAOVE ? 'Đã bảo vệ' : 'Đang thực hiện',
                field: row.LINHVUC || 'Chưa phân loại',
              })).filter((t: Topic) => t.name.trim().length > 0);
              setTopics(mapped);
              return;
            }
          }

          // 3. Fallback to sample topics
          setTopics([
            { id: 1, name: "Nghiên cứu ứng dụng Trí tuệ nhân tạo trong dạy học Toán THPT", author: "HV202201", score: 9.2, date: "15/10/2023", status: "Đã bảo vệ", field: "Khoa học giáo dục và đào tạo giáo viên" },
            { id: 2, name: "Phát triển năng lực tự học của học sinh thông qua mô hình lớp học đảo ngược", author: "HV202202", score: 8.8, date: "20/11/2023", status: "Đã bảo vệ", field: "Khoa học giáo dục và đào tạo giáo viên" },
            { id: 3, name: "Nghiên cứu thực trạng kỹ năng thích ứng nghề nghiệp của sinh viên sư phạm", author: "HV202305", score: 9.0, date: "10/05/2024", status: "Đã bảo vệ", field: "Khoa học xã hội và hành vi" }
          ]);
        } catch (err) {
          console.warn("Could not fetch online topics, using defaults:", err);
          setTopics([
            { id: 1, name: "Nghiên cứu ứng dụng Trí tuệ nhân tạo trong dạy học Toán THPT", author: "HV202201", score: 9.2, date: "15/10/2023", status: "Đã bảo vệ", field: "Khoa học giáo dục và đào tạo giáo viên" },
            { id: 2, name: "Phát triển năng lực tự học của học sinh thông qua mô hình lớp học đảo ngược", author: "HV202202", score: 8.8, date: "20/11/2023", status: "Đã bảo vệ", field: "Khoa học giáo dục và đào tạo giáo viên" }
          ]);
        }
      };
      fetchTopics();
    }
  }, [source]);

  // Realtime filter khi gõ nếu chọn internal
  useEffect(() => {
    if (source === 'internal') {
      if (searchTerm.trim()) {
        const normalizedQuery = searchTerm.trim().normalize('NFC').toLowerCase();
        const normalizedSelectedField = selectedField.normalize('NFC');
        const filtered = topics.filter(t =>
          t.name.normalize('NFC').toLowerCase().includes(normalizedQuery) &&
          (selectedField === FIELDS[0] || t.field.normalize('NFC') === normalizedSelectedField)
        );
        setResults(filtered);
        setHasSearched(true);
      } else {
        setResults([]);
        setHasSearched(false);
      }
    }
  }, [searchTerm, selectedField, source, topics]);

  const handleSearch = () => {
    if (!searchTerm.trim()) return;
    if (source === 'google') {
      const query = encodeURIComponent(searchTerm);
      window.open(`https://scholar.google.com/scholar?q=${query}`, '_blank');
    }
  };

  const handleReset = () => {
    setSearchTerm('');
    setResults([]);
    setTrendAnalysis(null); // <--- THÊM DÒNG NÀY (Để xóa bảng phân tích AI khi làm lại)
    setAnalysisError(null);
    setHasSearched(false);
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm p-8 animate-fade-in border border-gray-100 min-h-[600px]">
      <div className="text-center mb-8">
        <h2 className="text-3xl font-bold text-red-600 mb-2">Tra cứu Trùng lặp Đề tài</h2>
        <p className="text-green-700 font-medium">Kiểm tra xem ý tưởng của bạn đã có ai nghiên cứu tại ĐHSP TP.HCM chưa.</p>

      </div>

      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex gap-6 justify-center mb-2">
          <label className="flex items-center gap-2">
            <input type="radio" value="internal" checked={source === 'internal'} onChange={() => setSource('internal')} />
            <span className="text-sm font-medium text-gray-700">Nguồn ĐHSP TP.HCM</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" value="google" checked={source === 'google'} onChange={() => setSource('google')} />
            <span className="text-sm font-medium text-gray-700">Nguồn Google Scholar</span>
          </label>
        </div>

        {source === 'internal' && (
          <div className="mb-4 text-center">
            <select
              value={selectedField}
              onChange={e => setSelectedField(e.target.value)}
              className="border border-gray-300 rounded px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200"
            >
              {FIELDS.map(field => (
                <option key={field} value={field}>{field}</option>
              ))}
            </select>
          </div>
        )}

        {/* --- BẮT ĐẦU ĐOẠN CODE MỚI --- */}
        <div className={source === 'google' ? "flex flex-col gap-4 mb-6" : "flex gap-2 mb-6"}>
          
          {/* 1. KHUNG TÌM KIẾM (Luôn hiển thị) */}
          <textarea 
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            rows={2} // Mặc định hiển thị độ cao khoảng 2 dòng
            className="flex-1 w-full border-2 border-gray-200 rounded-3xl pl-6 pr-14 py-4 text-lg focus:outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-50 transition resize-none flex items-center"
            placeholder={source === 'internal' ? "Nhập tên đề tài để lọc dữ liệu..." : "Nhập từ khóa nghiên cứu chuyên sâu..."}
            style={{ minHeight: '60px' }} // Đảm bảo chiều cao tối thiểu đẹp
          />

          {/* 2. TRƯỜNG HỢP: NGUỒN ĐHSP TP.HCM (Internal) */}
          {/* Giao diện gọn: Chỉ hiện nút Làm lại nằm cùng hàng */}
          {source === 'internal' && (
            <button 
              onClick={handleReset}
              className="bg-gray-200 text-gray-700 px-6 rounded-full hover:bg-gray-300 transition font-bold whitespace-nowrap"
            >
              Làm lại
            </button>
          )}

          {/* 3. TRƯỜNG HỢP: GOOGLE SCHOLAR */}
          {/* Giao diện mở rộng: Các nút xuống dòng mới, canh giữa hoặc phải */}
          {source === 'google' && (
            <div className="flex flex-wrap gap-3 justify-center animate-fade-in">
              {/* Nút Tìm Google */}
              <button 
                onClick={handleSearch}
                className="bg-blue-600 text-white px-8 py-3 rounded-full hover:bg-blue-700 transition font-bold shadow-lg shadow-blue-200"
              >
                Tìm trên Google
              </button>

              {/* Nút Phân tích AI */}
              <button 
                onClick={handleAnalyzeTrends}
                disabled={isAnalyzing || !searchTerm.trim()}
                className="bg-purple-600 text-white px-8 py-3 rounded-full hover:bg-purple-700 transition font-bold flex items-center shadow-lg shadow-purple-200"
              >
                {isAnalyzing ? <span className="animate-spin mr-2">⏳</span> : <Sparkles size={18} className="mr-2"/>}
                Phân tích Xu hướng (AI)
              </button>

              {/* Nút Làm lại */}
              <button 
                onClick={handleReset}
                className="bg-gray-100 text-gray-600 px-6 py-3 rounded-full hover:bg-gray-200 transition font-bold"
              >
                Làm lại
              </button>
            </div>
          )}
        </div>
        {/* --- KẾT THÚC ĐOẠN CODE MỚI --- */}

        {/* --- THÔNG BÁO LỖI PHÂN TÍCH AI --- */}
        {analysisError && (
          <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-xl mb-6 flex items-start gap-3 animate-fade-in">
            <AlertCircle size={20} className="shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-semibold">Không thể phân tích xu hướng</p>
              <p className="mt-1">{analysisError}</p>
            </div>
          </div>
        )}

        {/* --- PHẦN HIỂN THỊ KẾT QUẢ PHÂN TÍCH TREND --- */}
        {trendAnalysis && (
          <div className="animate-fade-in mb-8">
            <h3 className="text-xl font-bold text-gray-800 mb-3 flex items-center justify-center">
              <TrendingUp className="mr-2 text-purple-600"/> Phân tích Xu hướng Nghiên cứu (AI Insight)
            </h3>

            {trendAnalysis.usedWebSearch === false && (
              <div className="mb-4 bg-blue-50 border border-blue-200 text-blue-800 px-4 py-2.5 rounded-xl text-xs text-center">
                Đang phân tích bằng <strong>tri thức học thuật sẵn có của AI</strong> (do hạn mức tìm kiếm web trực tiếp tạm hết). Cụ có thể bấm <strong>“Tìm trên Google”</strong> để xem thêm các bài báo mới nhất trên Google Scholar.
              </div>
            )}
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* CỘT VIỆT NAM */}
              <div className="bg-red-50 border border-red-100 rounded-2xl p-6 shadow-sm">
                <div className="flex items-center mb-4 border-b border-red-200 pb-2">
                  <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center mr-3">
                    <img src="https://flagcdn.com/w40/vn.png" alt="Vietnam Flag" className="w-6 h-6 object-contain" />
                  </div>
                  <h4 className="font-bold text-red-800 text-lg">Bối cảnh Việt Nam</h4>
                </div>
                
                <div className="space-y-4">
                  <div>
                    <p className="text-xs font-bold text-red-500 uppercase mb-1">Độ phổ biến & Số lượng</p>
                    <p className="font-medium text-gray-800">{trendAnalysis.vietnam?.quantity}</p>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-red-500 uppercase mb-1">Xu thế & Nhận định</p>
                    <div className="text-sm text-gray-600 leading-relaxed text-justify whitespace-pre-line">
                      {trendAnalysis.vietnam?.trend}
                    </div>
                    <p className="text-sm text-red-700 mt-2 italic bg-white p-2 rounded border border-red-100">
                      " {trendAnalysis.vietnam?.insight} "
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-red-500 uppercase mb-2 flex items-center"><Lightbulb size={14} className="mr-1"/> Gợi ý hướng đi phù hợp:</p>
                    <ul className="space-y-2">
                      {trendAnalysis.vietnam?.suggestions?.map((s: string, i: number) => (
                        <li key={i} className="flex items-start text-sm text-gray-700">
                          <span className="text-red-500 mr-2">•</span> {s}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>

              {/* CỘT THẾ GIỚI */}
              <div className="bg-blue-50 border border-blue-100 rounded-2xl p-6 shadow-sm">
                <div className="flex items-center mb-4 border-b border-blue-200 pb-2">
                  <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center mr-3">
                    <Globe className="text-blue-600" />
                  </div>
                  <h4 className="font-bold text-blue-800 text-lg">Bối cảnh Quốc tế</h4>
                </div>

                <div className="space-y-4">
                  <div>
                    <p className="text-xs font-bold text-blue-500 uppercase mb-1">Độ phổ biến</p>
                    <p className="font-medium text-gray-800">{trendAnalysis.world?.quantity}</p>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-blue-500 uppercase mb-1">Xu thế Thế giới</p>
                  <div className="text-sm text-gray-600 leading-relaxed text-justify whitespace-pre-line">
                    {trendAnalysis.world?.trend}
                  </div>
                    <p className="text-sm text-blue-700 mt-2 italic bg-white p-2 rounded border border-blue-100">
                      " {trendAnalysis.world?.insight} "
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-blue-500 uppercase mb-2 flex items-center"><Lightbulb size={14} className="mr-1"/> Hướng nghiên cứu tiên tiến:</p>
                    <ul className="space-y-2">
                      {trendAnalysis.world?.suggestions?.map((s: string, i: number) => (
                        <li key={i} className="flex items-start text-sm text-gray-700">
                          <span className="text-blue-500 mr-2">•</span> {s}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </div>

            {Array.isArray(trendAnalysis.sources) && trendAnalysis.sources.length > 0 && (
              <div className="mt-4 bg-gray-50 border border-gray-200 rounded-xl p-4">
                <p className="text-xs font-bold text-gray-500 uppercase mb-2">Nguồn tham khảo từ web</p>
                <div className="flex flex-wrap gap-2">
                  {trendAnalysis.sources.slice(0, 8).map((src: { url: string; title?: string }, idx: number) => (
                    <a
                      key={`${src.url}-${idx}`}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-blue-700 bg-white border border-blue-100 hover:bg-blue-50 px-3 py-1.5 rounded-lg transition truncate max-w-xs"
                      title={src.title || src.url}
                    >
                      {src.title || src.url}
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {hasSearched && source === 'internal' && (
          <div className="animate-fade-in">
            {results.length > 0 ? (
              <div className="space-y-4">
                <div className="bg-yellow-50 border border-yellow-200 p-4 rounded-lg flex items-start text-yellow-800 mb-4">
                  <AlertCircle size={20} className="mr-3 mt-1" />
                  <div>
                    <p className="font-semibold mb-2">Tìm thấy <strong>{results.length}</strong> đề tài có liên quan.</p>
                    <ul className="list-disc ml-5 text-sm space-y-1">
                      <li>Đề tài bạn nhập đã từng được nghiên cứu tại ĐHSP TP.HCM.</li>
                      <li>Việc trùng lặp có thể ảnh hưởng đến tính mới và khả năng được duyệt.</li>
                      <li>Hãy cân nhắc điều chỉnh tên đề tài, phạm vi nghiên cứu hoặc phương pháp tiếp cận.</li>
                      <li>Tham khảo hướng dẫn viết đề tài không trùng lặp hoặc liên hệ bộ phận đào tạo để được tư vấn.</li>
                    </ul>
                  </div>
                </div>

                {results.map(topic => (
                  <div key={topic.id} className="border border-gray-200 rounded-xl p-5 hover:shadow-md transition bg-white">
                    <div className="flex justify-between items-start">
                      <div>
                        <h3 className="font-bold text-lg text-blue-900 mb-1">{topic.name}</h3>
                        <p className="text-gray-600 text-sm mb-2"><User size={14} className="inline mr-1"/> {topic.author}</p>
                      </div>
                      <span className={`px-3 py-1 rounded-full text-xs font-bold ${
                        topic.status === 'Đã bảo vệ' ? 'bg-green-100 text-green-700' : 'bg-blue-100 text-blue-700'
                      }`}>
                        {topic.status}
                      </span>
                    </div>
                    {topic.status === 'Đã bảo vệ' && (
                        <div className="mt-3 flex space-x-6 text-sm text-gray-500 border-t pt-3">
                          <span className="flex items-center">
                            <CheckCircle size={14} className="mr-1 text-green-500" />
                            <span>Điểm:&nbsp;</span>
                            <strong>{topic.score !== null ? topic.score.toFixed(2) : 'N/A'}</strong>
                          </span>
                          <span className="flex items-center">
                            <Presentation size={14} className="mr-1 text-blue-500"/> Ngày bảo vệ: {topic.date}
                          </span>
                          <span className="flex items-center">
                            <Presentation size={14} className="mr-1 text-purple-500"/> Lĩnh vực: {topic.field}
                          </span>
                        </div>
                      )}

                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-10 bg-gray-50 rounded-xl border border-dashed border-gray-300">
                <CheckCircle size={48} className="mx-auto text-green-500 mb-4" />
                <h3 className="text-xl font-bold text-gray-800">Chưa phát hiện trùng lặp!</h3>
                <p className="text-gray-600 mt-2">Từ khóa "{searchTerm}" chưa có trong cơ sở dữ liệu.</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};