using System.Net;
using Newtonsoft.Json;
using TsWebDimensions;

internal static class Program
{
    private static void Main()
    {
        foreach (var status in new[] { HttpStatusCode.BadGateway, HttpStatusCode.ServiceUnavailable, HttpStatusCode.GatewayTimeout })
            foreach (var body in new[] { "<html>gateway unavailable</html>", "{\"error\":\"offline\"}" })
                try { DimensionCenterReplies.Decode(status, body); throw new Exception("outage was accepted"); }
                catch (HttpRequestException e) { if (e.StatusCode != status) throw; }
        foreach (var status in new[] { HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden, HttpStatusCode.NotFound, HttpStatusCode.Conflict, HttpStatusCode.TooManyRequests })
            try { DimensionCenterReplies.Decode(status, "{\"error\":\"rejected\"}"); throw new Exception("rejection was accepted"); }
            catch (InvalidOperationException) { }
        try { DimensionCenterReplies.Decode(HttpStatusCode.OK, "<html>wrong upstream</html>"); throw new Exception("malformed success was accepted"); }
        catch (JsonReaderException) { }
        var result = DimensionCenterReplies.Decode(HttpStatusCode.OK, "{\"session\":{\"fence\":5}}");
        if ((int?)result["session"]?["fence"] != 5) throw new Exception("valid response changed");
        Console.WriteLine("Dimension center reply checks passed: 13");
    }
}
