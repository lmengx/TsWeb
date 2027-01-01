using System.Net;
using Newtonsoft.Json.Linq;

namespace TsWebDimensions;

internal static class DimensionCenterReplies
{
    internal static JObject Decode(HttpStatusCode status, string content)
    {
        // A reverse proxy may return HTML instead of JSON when the center is
        // unreachable. Classify availability before parsing its response body.
        if ((int)status >= 500)
            throw new HttpRequestException("维度中心暂不可用", null, status);
        if ((int)status is < 200 or >= 300)
            throw new InvalidOperationException("维度中心拒绝请求：HTTP " + (int)status);
        return JObject.Parse(content);
    }
}
