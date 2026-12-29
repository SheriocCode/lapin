using System.Numerics;

namespace Lapin.Geometry;

/// <summary>Exact comparison of the oriented surfaces represented by two triangle meshes.</summary>
public static class MeshSurface
{
    // Each finite binary32 coordinate is an integer multiple of 2^-149. Working in
    // that common unit keeps differences and cross products exact at every scale.
    static BigInteger Units(float value)
    {
        int bits = BitConverter.SingleToInt32Bits(value);
        int exponent = (bits >> 23) & 255;
        int fraction = bits & 0x7fffff;
        BigInteger magnitude = exponent == 0 ? fraction : (BigInteger)(fraction | 0x800000) << (exponent - 1);
        return bits < 0 ? -magnitude : magnitude;
    }

    readonly record struct Direction(BigInteger X, BigInteger Y, BigInteger Z)
    {
        public static Direction Between(Vector3 a, Vector3 b) =>
            new(Units(b.X) - Units(a.X), Units(b.Y) - Units(a.Y), Units(b.Z) - Units(a.Z));

        public Direction Cross(Direction b) => new(Y * b.Z - Z * b.Y, Z * b.X - X * b.Z, X * b.Y - Y * b.X);

        public Direction Reduced()
        {
            var divisor = BigInteger.GreatestCommonDivisor(BigInteger.GreatestCommonDivisor(X, Y), Z);
            return new(X / divisor, Y / divisor, Z / divisor);
        }

        public Direction Axis() => (X.IsZero ? Y.IsZero ? Z : Y : X).Sign < 0
            ? new Direction(-X, -Y, -Z).Reduced() : Reduced();
    }

    // A point and an oriented normal identify a plane. At that point record
    // the signed change in edge coverage along each distinct line in the plane.
    readonly record struct Endpoint(Vector3 Point, Direction Normal, Direction Axis);

    /// <summary>Internal diagonals and edge subdivisions cancel. On each oriented
    /// plane the remaining boundary determines coverage, including holes and
    /// overlapping faces, since coverage is zero outside the finite mesh.</summary>
    public static bool Same(TriMesh a, TriMesh b)
    {
        if (a.Positions.AsSpan().SequenceEqual(b.Positions) && a.Indices.AsSpan().SequenceEqual(b.Indices))
            return true;
        if (a.Indices.Length == 0 || b.Indices.Length == 0) return false;
        var counts = new Dictionary<Endpoint, int>();
        return Accumulate(a, 1) && Accumulate(b, -1) && counts.Count == 0;

        bool Accumulate(TriMesh mesh, int sign)
        {
            var indices = mesh.Indices;
            var positions = mesh.Positions;
            if (indices.Length % 3 != 0 || positions.Length % 3 != 0) return false;
            for (int i = 0; i < indices.Length; i += 3)
            {
                if (!Read(indices[i], out var p) || !Read(indices[i + 1], out var q) || !Read(indices[i + 2], out var r))
                    return false;
                var pq = Direction.Between(p, q);
                var qr = Direction.Between(q, r);
                var normal = pq.Cross(qr);
                if (normal == default) return false; // Cannot assign a degenerate face to a unique plane.
                normal = normal.Reduced();
                Edge(p, q, normal, pq.Axis(), sign);
                Edge(q, r, normal, qr.Axis(), sign);
                Edge(r, p, normal, Direction.Between(r, p).Axis(), sign);
            }
            return true;

            bool Read(int index, out Vector3 point)
            {
                point = default;
                if ((uint)index >= positions.Length / 3) return false;
                point = new Vector3(positions.AsSpan(index * 3, 3));
                return float.IsFinite(point.X) && float.IsFinite(point.Y) && float.IsFinite(point.Z);
            }
        }

        void Edge(Vector3 from, Vector3 to, Direction normal, Direction axis, int sign)
        {
            Add(new(from, normal, axis), sign);
            Add(new(to, normal, axis), -sign);
        }

        void Add(Endpoint key, int sign)
        {
            int count = counts.GetValueOrDefault(key) + sign;
            if (count == 0) counts.Remove(key);
            else counts[key] = count;
        }
    }
}
