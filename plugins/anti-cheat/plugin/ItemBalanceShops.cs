using Terraria;

namespace TShockData;

// Vanilla 1.4.5.8 NPCInteractions.Initialize + Chest.SetupShop. This is a candidate
// catalog only. Do not invoke client-side SetupShop or replace Main.LocalPlayer on a server.
internal static class ItemBalanceShops
{
    internal static bool IsVendor(int type) => type is 17 or 19 or 20 or 38 or 54 or 107 or 108 or 124 or 142 or 160
        or 178 or 207 or 208 or 209 or 227 or 228 or 229 or 353 or 368 or 453 or 550 or 588 or 633 or 663;

    internal static int MedalPrice(int type) => type switch
    {
        3818 or 3824 or 3832 or 3829 => 5,
        3819 or 3825 or 3833 or 3830 or 3800 or 3801 or 3802 or 3797 or 3798 or 3799 or 3803 or 3804 or 3805 or 3806 or 3807 or 3808 => 15,
        3813 or 3871 or 3872 or 3873 or 3874 or 3875 or 3876 or 3877 or 3878 or 3879 or 3880 or 3881 or 3882 => 50,
        3820 or 3826 or 3834 or 3831 => 60,
        _ => 0
    };

    internal static bool Sells(int npc, int type) => npc switch
    {
        17 => type is 8 or 28 or 33 or 35 or 40 or 42 or 87 or 88 or 110 or 188 or
            189 or 279 or 282 or 346 or 488 or 931 or 965 or 967 or 1348 or 1614 or
            1786 or 1991 or 3108 or 3198 or 3506 or 3509 or 4063 or 4074 or 4388 or 4673 or
            5643,
        19 => type is 47 or 95 or 97 or 98 or 278 or 324 or 534 or 1261 or 1432 or 1736 or
            1737 or 1738 or 1783 or 1785 or 1836 or 2177 or 3108 or 4703 or 4915,
        20 => type is 8 or 27 or 59 or 62 or 63 or 66 or 67 or 114 or 194 or 369 or
            745 or 746 or 747 or 1828 or 1853 or 1854 or 2171 or 2886 or 3215 or 3216 or
            3217 or 3218 or 3219 or 3220 or 3221 or 3222 or 4041 or 4042 or 4043 or 4044 or
            4045 or 4046 or 4047 or 4048 or 4241 or 4385 or 4386 or 4430 or 4431 or 4432 or
            4433 or 4434 or 4435 or 4436 or 4437 or 4438 or 4439 or 4440 or 4441 or 4504 or
            4505 or 4508 or 5214 or 5309,
        38 => type is 166 or 167 or 168 or 265 or 937 or 1347 or 4824 or 4825 or 4826 or 4827 or
            5464 or 5481 or 5542,
        54 => type is 242 or 245 or 246 or 254 or 269 or 270 or 271 or 322 or 325 or 326 or
            503 or 504 or 505 or 864 or 865 or 869 or 873 or 874 or 875 or 981 or
            1275 or 1276 or 1288 or 1289 or 1429 or 1740 or 2856 or 2857 or 2858 or 2859 or
            3242 or 3243 or 3244 or 3246 or 3247 or 3362 or 3363 or 3730 or 3731 or 3733 or
            3734 or 3735 or 4685 or 4686 or 4704 or 4705 or 4706 or 4707 or 4708 or 4709 or
            4744 or 4994 or 4995 or 4996 or 4997 or 4998 or 4999 or 5308 or 5630,
        107 => type is 84 or 128 or 161 or 398 or 407 or 486 or 5324,
        108 => type is 149 or 487 or 496 or 500 or 507 or 508 or 531 or 576 or 1739 or 3186 or
            5461,
        124 => type is 509 or 510 or 513 or 529 or 530 or 538 or 541 or 542 or 543 or 583 or
            584 or 585 or 849 or 850 or 851 or 852 or 853 or 1263 or 2295 or 2739 or
            2799 or 3612 or 3616 or 3619 or 3627 or 3629 or 3707 or 3725 or 4261 or 4409 or
            4484 or 4485,
        142 => type is 588 or 589 or 590 or 596 or 597 or 598 or 1873 or 1874 or 1875 or 1876 or
            1877 or 1878 or 1879 or 1880 or 1881 or 1882 or 1883 or 1884 or 1885 or 1886 or
            1887 or 1888 or 1889 or 1890 or 1891 or 1892 or 1893 or 1894 or 1895 or 1896 or
            1897 or 1898 or 1899 or 1900 or 1901 or 1902 or 1903 or 1904 or 1905,
        160 => type is 756 or 783 or 787 or 868 or 1181 or 1551 or 5231,
        178 => type is 748 or 779 or 780 or 781 or 782 or 784 or 839 or 840 or 841 or 948 or
            995 or 1344 or 1742 or 2192 or 2193 or 2195 or 2197 or 2198 or 2203 or 2204 or
            3602 or 3603 or 3604 or 3605 or 3606 or 3607 or 3608 or 3609 or 3610 or 3618 or
            3623 or 3663 or 4142 or 4472 or 5392 or 5393 or 5394,
        207 => type is 1037 or 1120 or 1741 or 1969 or 2871 or 2872 or 2874 or 3248 or 4662 or 4663 or
            5920,
        208 => type is 859 or 970 or 971 or 972 or 973 or 1000 or 1168 or 1345 or 1449 or 1450 or
            2700 or 2738 or 2868 or 3214 or 3253 or 3369 or 3546 or 3548 or 3732 or 3736 or
            3737 or 3738 or 3739 or 3740 or 3741 or 3742 or 3743 or 3744 or 3745 or 3746 or
            3747 or 3749 or 4470 or 4552 or 4553 or 4681 or 4682 or 4702 or 4743 or 4791,
        209 => type is 760 or 771 or 772 or 773 or 774 or 1346 or 1743 or 1744 or 1745 or 2862 or
            3109 or 3664 or 4392 or 4409 or 4445 or 4446 or 4459 or 5451 or 5452 or 5598 or
            5599 or 5738 or 5928,
        227 => type is 1071 or 1072 or 1073 or 1074 or 1075 or 1076 or 1077 or 1078 or 1079 or 1080 or
            1081 or 1082 or 1083 or 1084 or 1097 or 1098 or 1099 or 1100 or 1481 or 1482 or
            1483 or 1484 or 1485 or 1486 or 1487 or 1488 or 1489 or 1490 or 1491 or 1492 or
            1493 or 1494 or 1948 or 1949 or 1950 or 1951 or 1952 or 1953 or 1954 or 1955 or
            1956 or 1957 or 1966 or 1967 or 1968 or 2008 or 2009 or 2010 or 2011 or 2012 or
            2013 or 2014 or 2158 or 2159 or 2160 or 4668 or 4723 or 4724 or 4725 or 4726 or
            4727 or 4728 or 4729 or 5245 or 5251 or 5257 or 5344 or 5491,
        228 => type is 909 or 910 or 940 or 941 or 942 or 943 or 944 or 945 or 986 or 1158 or
            1159 or 1160 or 1161 or 1162 or 1167 or 1171 or 1261 or 1339 or 1430 or 1791 or
            1836 or 2999 or 4417 or 4922 or 6147,
        229 => type is 876 or 877 or 878 or 928 or 929 or 1180 or 1337 or 2434 or 5926,
        353 => type is 1977 or 1978 or 1979 or 1980 or 1981 or 1982 or 1983 or 1984 or 1985 or 1986 or
            1990 or 2863 or 3259 or 5104 or 5577,
        368 => Main.travelShop.Contains(type),
        453 => type is 8 or 28 or 40 or 166 or 188 or 282 or 284 or 285 or 517 or 946 or
            953 or 965 or 3001 or 3002 or 3003 or 3004 or 3043 or 3068 or 3069 or 3084 or
            3258 or 3310 or 3311 or 3312 or 3313 or 3316 or 3334 or 4341 or 5326 or 5377 or
            5540 or 5640 or 5641 or 5642,
        550 => type is 353 or 3816 or 3828,
        588 => type is 3989 or 4039 or 4040 or 4049 or 4083 or 4084 or 4085 or 4086 or 4087 or 4088 or
            4089 or 4092 or 4093 or 4094 or 4095 or 4135 or 4136 or 4137 or 4138 or 4264 or
            4265 or 4319 or 4320 or 4587 or 4588 or 4589 or 4590 or 4591 or 4592 or 4593 or
            4594 or 4595 or 4596 or 4597 or 4598 or 4599 or 4600 or 4601 or 4658 or 4659 or
            4660 or 4661,
        633 => type is 8 or 4560 or 4672 or 4676 or 4677 or 4701 or 4716 or 4735 or 4736 or 4759 or
            4762 or 4763 or 4765 or 4766 or 4767 or 4768 or 4769 or 4770 or 4771 or 4772 or
            4773 or 4775 or 4776 or 4777 or 4785 or 4786 or 4787 or 4788 or 4829 or 4830 or
            4871 or 4907 or 4910 or 4951 or 4955 or 5253 or 5285 or 5466 or 5635,
        663 => type is 854 or 855 or 857 or 905 or 1309 or 1358 or 1859 or 2584 or 4144 or 4875 or
            4876 or 4916 or 4917 or 4918 or 4919 or 4920 or 4921 or 5044 or 5071 or 5072 or
            5073 or 5076 or 5077 or 5078 or 5079 or 5080 or 5081 or 5082 or 5083 or 5084 or
            5085 or 5086 or 5087 or 5088 or 5222 or 5228 or 5266 or 5310 or 5652,
        _ => false
    };
}
